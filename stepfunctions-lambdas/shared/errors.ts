/**
 * Custom error classes for the media processing workflow.
 * Maps to Camunda BPMN error codes for Step Functions Catch blocks.
 *
 * Step Functions identifies errors by the `name` property on thrown errors.
 * These classes ensure consistent error naming across all Lambda functions.
 */

/** Base error for all workflow errors */
export class WorkflowError extends Error {
  constructor(message: string, name: string) {
    super(message);
    this.name = name;
    // Restore prototype chain (TypeScript class inheritance quirk)
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when media info extraction fails.
 * Maps to Camunda Error Boundary Event: EXTRACTION_FAILED
 * Caught by ASL: "ErrorEquals": ["ExtractionFailed"]
 */
export class ExtractionFailedError extends WorkflowError {
  constructor(message: string) {
    super(message, 'ExtractionFailed');
  }
}

/**
 * Thrown when video or audio transcoding fails.
 * Maps to Camunda Error Boundary Event: TRANSCODE_FAILED
 * Caught by ASL: "ErrorEquals": ["TranscodeFailed"]
 */
export class TranscodeFailedError extends WorkflowError {
  constructor(message: string) {
    super(message, 'TranscodeFailed');
  }
}

/**
 * Thrown when a required environment variable is missing.
 * Fails fast at invocation start rather than mid-execution.
 */
export class ConfigurationError extends WorkflowError {
  constructor(variableName: string) {
    super(
      `Required environment variable ${variableName} is not configured`,
      'ConfigurationError',
    );
  }
}
