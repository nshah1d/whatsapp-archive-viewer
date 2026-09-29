/**
 * Resource limits for the reader and the command-line tool. Each is a rejection boundary:
 * input over a limit stops the operation with an error, and nothing is silently truncated.
 */
export const LIMITS = Object.freeze({
    sourceBytes: 128 * 1024 * 1024,
    conversationBytes: 256 * 1024 * 1024,
    records: 1000000,
    messageCharacters: 524288,
    diagnosticGroups: 10000,
    diagnosticSamples: 200,
    queryCharacters: 512,
    pageRecords: 180,
    exportBytes: 64 * 1024 * 1024,
});
/** An expected failure whose message is written for the reader and whose `code` callers can branch on. */
export class ChronicleError extends Error {
    constructor(code, message, details = {}) {
        super(message);
        this.name = 'ChronicleError';
        this.code = code;
        this.details = details;
    }
}
/**
 * Stops the current operation unless `condition` holds.
 * @param {unknown} condition
 * @param {string} code
 * @param {string} message
 * @param {object} [details]
 * @throws {ChronicleError} when `condition` is falsy.
 */
export function invariant(condition, code, message, details = {}) {
    if (!condition)
        throw new ChronicleError(code, message, details);
}
