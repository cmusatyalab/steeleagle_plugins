// Package inferredmission analyzes uploaded MP4s and live camera streams.
// It cuts each into sections, asks a vision model what mission the vehicle
// is flying in each section, and drafts that mission as DSL. With
// auto_deploy, it sends a live section's mission to the vehicle as its
// data-link-loss fallback.
//
// It is experiment code, kept so the experiments can be rerun.
//
// Files:
//   - service.go: the Service, its runs and sessions, and starting and
//     stopping them.
//   - http.go: the /api/inferred-mission routes, including pausing,
//     resuming and stopping runs; management.go: renaming and archiving
//     runs, and their download names.
//   - settings.go: the settings, which live in aiconfig, and the section
//     arithmetic.
//   - video.go and media.go: analyzing an uploaded video, and probing and
//     sampling it with FFmpeg.
//   - live.go: analyzing a live camera stream from the GCS's feed.
//   - evidence.go: telemetry and detections a live run gives the model as
//     evidence.
//   - tracking.go: Track missions: the detector to follow, checking the
//     target, and deploying missions to the vehicle.
//   - vision.go: the prompt (prompts/v7.md) and reading the model's answer.
//     vision_v6.go and vision_v7.go are the two prompt versions; both are
//     still read, so runs made with v6 can be rerun.
//   - mission_draft.go: the DSL for each kind of task.
//   - storage.go: reading and writing the runs' JSON files.
//
// detector-context.md describes the detector evidence.
package inferredmission
