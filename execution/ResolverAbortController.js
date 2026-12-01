"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ResolverAbortController = void 0;
class ResolverAbortController {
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
exports.ResolverAbortController = ResolverAbortController;
//# sourceMappingURL=ResolverAbortController.js.map