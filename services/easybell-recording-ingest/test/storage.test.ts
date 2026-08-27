import assert from "node:assert/strict";
import test from "node:test";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetBucketVersioningCommand,
  ListObjectVersionsCommand,
} from "@aws-sdk/client-s3";
import { AudioStorage } from "../src/storage.js";

test("requires versioning, deletes exact versions, and sweeps absolute-expiry versions", async () => {
  const commands: object[] = [];
  const old = new Date("2026-08-19T00:00:00.000Z");
  const justExpired = new Date("2026-08-20T11:59:59.000Z");
  const justRetained = new Date("2026-08-20T12:00:01.000Z");
  const fresh = new Date("2026-08-26T00:00:00.000Z");
  const fakeClient = {
    async send(command: object) {
      commands.push(command);
      if (command instanceof GetBucketVersioningCommand) return { Status: "Enabled" };
      if (command instanceof ListObjectVersionsCommand) return {
        IsTruncated: false,
        Versions: [
          { Key: "temporary/easybell-recordings/v1/old.wav", VersionId: "old-version", LastModified: old },
          { Key: "temporary/easybell-recordings/v1/expired.wav", VersionId: "expired-version", LastModified: justExpired },
          { Key: "temporary/easybell-recordings/v1/retained.wav", VersionId: "retained-version", LastModified: justRetained },
          { Key: "temporary/easybell-recordings/v1/fresh.wav", VersionId: "fresh-version", LastModified: fresh },
        ],
        DeleteMarkers: [
          { Key: "temporary/easybell-recordings/v1/marker.wav", VersionId: "marker-version", LastModified: old },
        ],
      };
      if (command instanceof DeleteObjectsCommand) return { Errors: [] };
      if (command instanceof DeleteObjectCommand) return {};
      throw new Error("unexpected command");
    },
  };
  const storage = new AudioStorage({
    accessKeyId: "test",
    bucket: "private-bucket",
    prefix: "temporary/easybell-recordings/v1/",
    region: "eu-central-1",
    s3Client: fakeClient,
    secretAccessKey: "test",
  });
  await storage.assertVersioningEnabled();
  assert.equal(await storage.sweepExpired(Date.parse("2026-08-27T00:00:00.000Z")), 3);
  await storage.deleteExact("temporary/easybell-recordings/v1/old.wav", "old-version");

  const batch = commands.find((command) => command instanceof DeleteObjectsCommand) as DeleteObjectsCommand;
  assert.deepEqual(batch.input.Delete?.Objects, [
    { Key: "temporary/easybell-recordings/v1/old.wav", VersionId: "old-version" },
    { Key: "temporary/easybell-recordings/v1/expired.wav", VersionId: "expired-version" },
    { Key: "temporary/easybell-recordings/v1/marker.wav", VersionId: "marker-version" },
  ]);
  const exact = commands.at(-1) as DeleteObjectCommand;
  assert.equal(exact.input.VersionId, "old-version");
});
