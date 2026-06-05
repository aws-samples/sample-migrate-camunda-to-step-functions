import {
  WorkflowError,
  ExtractionFailedError,
  TranscodeFailedError,
  ConfigurationError,
} from '../../stepfunctions-lambdas/shared/errors';

describe('WorkflowError', () => {
  it('sets message and name correctly', () => {
    const error = new WorkflowError('test message', 'TestError');
    expect(error.message).toBe('test message');
    expect(error.name).toBe('TestError');
  });

  it('is an instance of Error', () => {
    const error = new WorkflowError('test', 'TestError');
    expect(error).toBeInstanceOf(Error);
  });

  it('has a proper stack trace', () => {
    const error = new WorkflowError('test', 'TestError');
    expect(error.stack).toBeDefined();
    expect(error.stack).toContain('TestError');
  });
});

describe('ExtractionFailedError', () => {
  it('has name "ExtractionFailed" for Step Functions Catch block', () => {
    const error = new ExtractionFailedError('S3 object not found');
    expect(error.name).toBe('ExtractionFailed');
    expect(error.message).toBe('S3 object not found');
  });

  it('is an instance of WorkflowError and Error', () => {
    const error = new ExtractionFailedError('test');
    expect(error).toBeInstanceOf(WorkflowError);
    expect(error).toBeInstanceOf(Error);
  });
});

describe('TranscodeFailedError', () => {
  it('has name "TranscodeFailed" for Step Functions Catch block', () => {
    const error = new TranscodeFailedError('MediaConvert job failed');
    expect(error.name).toBe('TranscodeFailed');
    expect(error.message).toBe('MediaConvert job failed');
  });

  it('is an instance of WorkflowError and Error', () => {
    const error = new TranscodeFailedError('test');
    expect(error).toBeInstanceOf(WorkflowError);
    expect(error).toBeInstanceOf(Error);
  });
});

describe('ConfigurationError', () => {
  it('includes variable name in message', () => {
    const error = new ConfigurationError('WORKFLOW_TABLE');
    expect(error.name).toBe('ConfigurationError');
    expect(error.message).toContain('WORKFLOW_TABLE');
    expect(error.message).toContain('not configured');
  });

  it('is an instance of WorkflowError and Error', () => {
    const error = new ConfigurationError('TEST_VAR');
    expect(error).toBeInstanceOf(WorkflowError);
    expect(error).toBeInstanceOf(Error);
  });
});
