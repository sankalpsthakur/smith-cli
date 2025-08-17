import pino from 'pino';

export function createLogger() {
  // Return a dummy logger for version/help commands to avoid keeping process alive
  if (process.argv.some(arg => ['--version', '-V', '--help', '-h'].includes(arg))) {
    return {
      info: () => {},
      error: () => {},
      debug: () => {},
      warn: () => {},
      fatal: () => {},
      trace: () => {},
      child: () => createLogger()
    } as any;
  }
  
  // Use simpler logging without pino-pretty to avoid hanging
  return pino({
    name: 'smith-cli',
    level: process.env.LOG_LEVEL || 'error',
    // Remove pino-pretty transport which keeps process alive
    transport: undefined
  });
}
