export class ConfigError extends Error {
  constructor(message: string, public details: string[] = []) {
    super(details.length ? `${message}\n  - ${details.join('\n  - ')}` : message);
    this.name = 'ConfigError';
  }
}
