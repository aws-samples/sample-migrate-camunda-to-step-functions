/**
 * Structured logger for Lambda functions.
 *
 * Outputs JSON to stdout/stderr for CloudWatch Insights queryability.
 * Every log entry includes the workflowId for correlation across
 * distributed traces.
 *
 * Usage:
 *   const log = createLogger('extract-media-info', event.workflowId);
 *   log.info('Processing started', { bucket, key });
 *   log.error('Failed', { error: err.message });
 *
 * CloudWatch Insights query:
 *   fields @timestamp, message, workflowId, data
 *   | filter workflowId = 'workflow-abc-123'
 *   | sort @timestamp asc
 */

export interface Logger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

interface LogEntry {
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  function: string;
  workflowId: string;
  timestamp: string;
  data?: Record<string, unknown>;
}

/**
 * Create a structured logger bound to a function name and workflow ID.
 * All log entries include these fields for correlation.
 */
export function createLogger(functionName: string, workflowId: string): Logger {
  const emit = (level: LogEntry['level'], message: string, data?: Record<string, unknown>): void => {
    const entry: LogEntry = {
      level,
      message,
      function: functionName,
      workflowId,
      timestamp: new Date().toISOString(),
      ...(data && { data }),
    };

    const output = JSON.stringify(entry);

    if (level === 'ERROR') {
      process.stderr.write(output + '\n');
    } else {
      process.stdout.write(output + '\n');
    }
  };

  return {
    info: (message, data) => emit('INFO', message, data),
    warn: (message, data) => emit('WARN', message, data),
    error: (message, data) => emit('ERROR', message, data),
  };
}
