export class ResolverAbortController {
    constructor() {
        this.aborted = false;
        this.getAbortSignal = () => {
            if (!this.controller) {
                this.controller = new AbortController();
                if (this.aborted) {
                    this.controller.abort(this.reason);
                }
            }
            return this.controller.signal;
        };
    }
    abort(reason) {
        if (this.aborted) {
            return;
        }
        this.aborted = true;
        this.reason = reason;
        this.controller?.abort(reason);
    }
}
//# sourceMappingURL=ResolverAbortController.mjs.map