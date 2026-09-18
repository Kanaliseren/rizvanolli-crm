import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";

const environment = {
  DEDUPE_PEPPER: "p".repeat(48),
  DEEPGRAM_API_KEY: "deepgram-secret",
  DEEPGRAM_CALLBACK_TOKEN: "c".repeat(48),
  DREN_INTERNAL_EXTENSION: "employee-b",
  DREN_UPLOAD_TOKEN: "b".repeat(48),
  NAND_INTERNAL_EXTENSION: "employee-a",
  NAND_UPLOAD_TOKEN: "a".repeat(48),
  RECORDING_S3_ACCESS_KEY_ID: "s3-access",
  RECORDING_S3_BUCKET: "private-recordings",
  PUBLIC_BASE_URL: "https://recordings.example.invalid",
  RECORDING_S3_PREFIX: "temporary/easybell-recordings/v1/",
  RECORDING_S3_REGION: "eu-central-1",
  RECORDING_S3_SECRET_ACCESS_KEY: "s3-secret",
  REDIS_URL: "redis://private.invalid:6379",
  TWENTY_API_KEY: "twenty-secret",
  TWENTY_BASE_URL: "https://crm.example.invalid",
};

test("hashes upload tokens and accepts channel mapping only when explicit", () => {
  const config = loadConfig(environment);
  assert.equal(config.employeeChannelIndex, undefined);
  assert.notEqual(config.endpoints[0]?.tokenDigest.toString("hex"), environment.NAND_UPLOAD_TOKEN);
  assert.equal(loadConfig({ ...environment, EMPLOYEE_CHANNEL_INDEX: "1" }).employeeChannelIndex, 1);
});

test("requires distinct high-entropy upload tokens", () => {
  assert.throws(() => loadConfig({ ...environment, DREN_UPLOAD_TOKEN: environment.NAND_UPLOAD_TOKEN }), /must differ/);
  assert.throws(() => loadConfig({ ...environment, NAND_UPLOAD_TOKEN: "short" }), /Invalid configuration/);
});

test("allows distinct device tokens to share one AMI extension", () => {
  const config = loadConfig({ ...environment, DREN_INTERNAL_EXTENSION: environment.NAND_INTERNAL_EXTENSION });

  assert.deepEqual(config.endpoints[0]?.extensions, [environment.NAND_INTERNAL_EXTENSION]);
  assert.deepEqual(config.endpoints[1]?.extensions, [environment.NAND_INTERNAL_EXTENSION]);
  assert.notDeepEqual(config.endpoints[0]?.tokenDigest, config.endpoints[1]?.tokenDigest);
});

test("keeps follow-up Task creation off unless explicitly enabled and maps assignees per endpoint", () => {
  assert.equal(loadConfig(environment).createFollowUpTasks, false);
  assert.equal(loadConfig(environment).endpoints[0]?.workspaceMemberId, undefined);
  const enabled = loadConfig({
    ...environment,
    CREATE_FOLLOW_UP_TASKS: "true",
    NAND_WORKSPACE_MEMBER_ID: "66666666-6666-4666-8666-666666666666",
  });
  assert.equal(enabled.createFollowUpTasks, true);
  assert.equal(enabled.endpoints[0]?.workspaceMemberId, "66666666-6666-4666-8666-666666666666");
  assert.equal(enabled.endpoints[1]?.workspaceMemberId, undefined);
  assert.throws(() => loadConfig({ ...environment, NAND_WORKSPACE_MEMBER_ID: "not-a-uuid" }), /Invalid configuration/);
});

test("accepts a comma-separated extension list per employee", () => {
  const config = loadConfig({ ...environment, NAND_INTERNAL_EXTENSION: " Shared outbound line , Extension 1,Extension 1, " });
  assert.deepEqual(config.endpoints[0]?.extensions, ["Shared outbound line", "Extension 1"]);
  assert.deepEqual(config.endpoints[1]?.extensions, ["employee-b"]);
  assert.throws(() => loadConfig({ ...environment, NAND_INTERNAL_EXTENSION: " , " }), /Invalid configuration/);
  assert.throws(() => loadConfig({ ...environment, DREN_INTERNAL_EXTENSION: "x".repeat(65) }), /Invalid configuration/);
});
