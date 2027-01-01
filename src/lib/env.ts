// Load .env when present (local runs). Variables already set in the environment win,
// so Render and CI, which pass them directly, are unaffected. Import this first.
try {
  process.loadEnvFile();
} catch {
  /* no .env file */
}
