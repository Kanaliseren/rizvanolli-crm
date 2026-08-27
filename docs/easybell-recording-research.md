# Easybell call-recording integration research

Research date: 2026-08-27. Scope: public first-party Easybell documentation and read-only inspection. No Easybell setting was changed. The settled implementation scope in `docs/easybell-recording-ingest.md` supersedes product recommendations in this research.

## Conclusion

Easybell documents recording in its mobile Easybell/VoIP to go app rather than PBX-level recording. The app can automatically record calls, create separate participant channels, choose local retention, and upload a completed WAV to a configured URL. Easybell documents HTTP `PUT`, but the production iOS build observed during the controlled rollout used `POST`; the receiver therefore supports both methods through one authenticated handler. Easybell's Cloud Telefonanlage webinar explicitly directs users to the app for recording because direct Cloud Telefonanlage recording is unavailable. ([app settings](https://www.easybell.de/hilfe/telefon-konfiguration/easybell-app/voip-to-go-einstellungen/), [webinar](https://www.easybell.de/business/webinare/cloud-telefonanlage/))

That supports the lean flow:

```text
Easybell iOS app
  -> automatic multichannel recording
  -> authenticated HTTPS POST or PUT
  -> private temporary storage and durable job
  -> existing AMI Call correlation
  -> EU transcription and private summary
  -> update the existing Twenty Call
```

The documented upload capability belongs to the mobile app. Easybell's desktop-client setup does not document the same recording controls, and Cloud Telefonanlage Pro is not required for the mobile-app path. ([desktop setup](https://www.easybell.de/hilfe/telefon-konfiguration/easybell-app/desktop-client-der-easybell-app-einrichten/))

## Capability evidence

| Need | First-party evidence | Implementation consequence |
| --- | --- | --- |
| Automatic recording | `Alle Anrufe aufnehmen` records calls in the mobile app. | The two controlled users must place business calls through the Easybell iOS app. |
| Separate speakers | `Multikanal` writes one WAV track per participant. | Use multichannel transcription and verify channel order; do not add diarization. |
| Audio format | The app lists 8 kHz WAV, 16 kHz PCM16 WAV, and 48 kHz Ogg Opus. | Start with 16 kHz PCM16 WAV for broad batch-transcription support. |
| Automated handoff | Easybell documents an HTTP `PUT` body, while the production iOS build emitted `POST`. | Accept both methods only on the exact authenticated route and validate the body rather than headers or filename. |
| Device retention | `Löschen nach` controls local automatic deletion. | Keep seven days on iOS during the controlled test. |
| Signal/tone | The app can play a recurring signal and shows a disclaimer when it is disabled. | Signal configuration and the final legal consent script are outside version one under the settled product decision. |
| Live call identity | Easybell exposes AMI for CRM/CTI integrations. | The existing private connector remains authoritative for endpoints, timing, direction, and Call creation. |
| Upload metadata/retries | Public documentation specifies PUT plus recording body, but the controlled rollout observed POST and oldest-first retry attempts after failures. Headers, filename, redirects, timeouts, and channel order remain undocumented. | Support the observed method alias without weakening authentication, and learn only privacy-safe behavior in controlled tests. |

The upload documentation is on [Easybell's app settings page](https://www.easybell.de/hilfe/telefon-konfiguration/easybell-app/voip-to-go-einstellungen/). AMI configuration is documented in [Easybell's TAPI/AMI guide](https://www.easybell.de/hilfe/cloud-telefonanlage/tapi-funktionen-mit-der-cloud-telefonanlage-nutzen/). Public materials reviewed did not document a recording-list/download API or call-history webhook; manual call-list export is not a suitable real-time integration. ([call-list guide](https://www.easybell.de/hilfe/fragen/vertragsfragen/antwort/anzeige-meines-einzelverbindungsnachweises-evn-und-oder-der-anruflisten-meiner-online-telefonanlage-aendern/))

## Existing deployment fit

The private Easybell AMI connector already groups logical calls, applies exact Person/Company phone matching, durably synchronizes one custom Twenty Call, and refuses ambiguous endpoint/call states. Recording ingest should not make that service public or create a second Call. A separate public receiver can use the per-user endpoint identity, upload time, decoded WAV duration, and the existing Call's AMI metadata to select exactly one record.

The Call object already relates to Person and Company. Transcript, summary, processing state, outcome, language, and follow-up values belong on that Call. The audio itself does not belong in Twenty. A separate least-privilege Twenty key prevents the new public-facing process from inheriting AMI create permission or master-data write permission.

## Questions reserved for the controlled tests

1. Which request metadata and `Content-Type` the deployed iOS version sends, without retaining or printing sensitive headers.
2. Whether one completed file arrives only after hangup and which success response the app accepts.
3. Whether delivery retries or duplicates after a lost response or network recovery.
4. Whether channel 0 or channel 1 is consistently the employee track.
5. Whether upload delay and WAV duration are sufficiently stable for the conservative AMI correlation window.
6. Whether the exact iOS screens expose automatic recording, multichannel, PCM16 format, Upload URL, and seven-day deletion as documented.

Do not answer undocumented behavior by guessing. Record only privacy-safe operational observations in the final rollout report.
