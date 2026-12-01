/** @internal */
export declare class ResolverAbortController {
    controller?: AbortController;
    aborted: boolean;
    reason: unknown;
    getAbortSignal: () => AbortSignal;
    abort(reason?: unknown): void;
}
