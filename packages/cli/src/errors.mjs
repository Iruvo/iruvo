// Errors that carry an exit code. Everything the user should see as one clean line is a CliError.
export class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

/** Bad flags or arguments. Exit code 2. */
export class UsageError extends CliError {
  constructor(message) {
    super(message, 2);
    this.name = "UsageError";
  }
}

/** The API answered with an error, or did not answer properly. Exit code 1. */
export class ApiError extends CliError {
  constructor(message, { status = null, code = null } = {}) {
    super(message, 1);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** A recomputed hash did not match. Exit code 3. */
export class VerifyError extends CliError {
  constructor(message) {
    super(message, 3);
    this.name = "VerifyError";
  }
}
