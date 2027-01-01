export const EXIT = {
  OK: 0, UNEXPECTED: 1, USAGE: 2, CONNECT: 3, METHOD: 4, TIMEOUT: 5, REDIRECT: 6, CONFIRM: 7, RATE_LIMIT: 8, UNKNOWN_OUTCOME: 9,
};

export class TrueNASError extends Error {
  constructor(exitCode, message, details = {}) {
    super(message);
    this.name = "TrueNASError";
    this.exitCode = exitCode;
    Object.assign(this, details);
  }
}

// The connection went away while a call was waiting for its reply.
export class ConnectionLost extends TrueNASError {
  constructor(message) { super(EXIT.CONNECT, message); }
}

export const usage = (message) => new TrueNASError(EXIT.USAGE, message);

export function unknownOutcome(what) {
  return new TrueNASError(EXIT.UNKNOWN_OUTCOME,
    `${what} This change may or may not have happened. Check the current state on the NAS before running it again.`);
}
