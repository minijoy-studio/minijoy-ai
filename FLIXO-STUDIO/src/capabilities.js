export const STUDIO = Object.freeze({
  service: "FLIXO AI Studio",
  version: "0.1.0",
  mode: "planning-only",
  pipeline: Object.freeze({
    module: "FLIXO/film-pipeline.js",
    schemaVersion: "1.0.0",
    status: "imported"
  }),
  durations: Object.freeze([5, 10, 15, 20, 30]),
  sceneSeconds: Object.freeze({ min: 5, max: 60, default: 15 }),
  suggestedGenres: Object.freeze([
    "Drama",
    "Detective & Mystery",
    "Romance",
    "Thriller",
    "Trailer / Short",
    "Human story"
  ]),
  providers: Object.freeze({
    video: "not-connected",
    audio: "not-connected",
    export: "not-connected"
  }),
  limitations: Object.freeze([
    "Plans are planning documents, not rendered films.",
    "Plans are stored in memory and are lost when the server restarts.",
    "Video, audio, editing, and export providers are not connected.",
    "There are no user accounts. Set STUDIO_API_TOKEN before binding beyond loopback."
  ])
});
