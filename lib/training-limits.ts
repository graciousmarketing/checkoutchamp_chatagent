/** Limits shared by the admin page (browser) and the training store (server). */

/** Largest file the admin page accepts for upload. Only the text read from it is sent to the server. */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024

/** Most characters one FAQ, instruction or knowledge entry can hold (about 25,000 tokens). */
export const CONTENT_MAX = 100_000

/** Total size of the saved training data. Old history is dropped first to stay under it. */
export const DOC_MAX_CHARS = 4_000_000

/** File types the admin page can read text from. */
export const UPLOAD_ACCEPT = '.pdf,.docx,.pptx,.txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.xml,.rtf'
