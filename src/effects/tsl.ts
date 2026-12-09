/**
 * Type of TSL node expressions in the effects kit. three's TSL typings cannot express the node
 * graphs written here (swizzles, `.toVar()`, math chained on `uniform()` results), so nodes are
 * typed loosely, as in the SDK itself.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TSLNode = any;
