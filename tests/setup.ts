// Load .env when present (local runs); CI passes env vars directly.
try {
  process.loadEnvFile();
} catch {
  /* no .env file */
}
