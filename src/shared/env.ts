export function loadEnv(): void {
  try {
    process.loadEnvFile();
  } catch {
    // .env is optional in production/CI where env vars are injected directly
  }
}
