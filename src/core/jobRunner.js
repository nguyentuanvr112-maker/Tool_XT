'use strict';

const { randomUUID } = require('node:crypto');

class JobRunner {
    constructor() {
        this.activeJob = null;
    }

    isRunning() {
        return Boolean(this.activeJob);
    }

    snapshot() {
        if (!this.activeJob) {
            return {
                running: false,
                id: '',
                total: 0,
                completed: 0,
                cancelRequested: false
            };
        }
        const { id, total, completed, cancelRequested } = this.activeJob;
        return { running: true, id, total, completed, cancelRequested };
    }

    start({ items, concurrency, delayMs, worker, onProgress, onSettled }) {
        if (this.activeJob) throw new Error('Đã có một tác vụ đang chạy');
        if (!Array.isArray(items) || items.length === 0) throw new Error('Danh sách tác vụ trống');

        const controller = new AbortController();
        const job = {
            id: `job_${randomUUID()}`,
            total: items.length,
            completed: 0,
            cancelRequested: false,
            controller
        };
        this.activeJob = job;

        setImmediate(async () => {
            let cursor = 0;
            const nextItem = () => {
                if (controller.signal.aborted || cursor >= items.length) return null;
                const index = cursor;
                cursor += 1;
                return { item: items[index], index };
            };

            const runWorker = async () => {
                while (!controller.signal.aborted) {
                    const entry = nextItem();
                    if (!entry) break;
                    try {
                        await worker(entry.item, controller.signal, entry.index);
                    } finally {
                        job.completed += 1;
                        onProgress?.(this.snapshot());
                    }
                    if (delayMs > 0 && !controller.signal.aborted) {
                        await JobRunner.delay(delayMs, controller.signal).catch(() => {});
                    }
                }
            };

            try {
                const workerCount = Math.min(concurrency, items.length);
                await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
            } finally {
                const canceled = controller.signal.aborted;
                const finalSnapshot = {
                    running: false,
                    id: job.id,
                    total: job.total,
                    completed: job.completed,
                    cancelRequested: job.cancelRequested
                };
                this.activeJob = null;
                await onSettled?.({ canceled, job: finalSnapshot });
            }
        });

        return this.snapshot();
    }

    cancel() {
        if (!this.activeJob) return false;
        this.activeJob.cancelRequested = true;
        this.activeJob.controller.abort();
        return true;
    }

    static delay(ms, signal) {
        return new Promise((resolve, reject) => {
            const finish = () => {
                signal?.removeEventListener('abort', abort);
                resolve();
            };
            const abort = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                const error = new Error('Đã hủy tác vụ');
                error.code = 'ERR_CANCELED';
                reject(error);
            };
            const timer = setTimeout(finish, ms);
            if (!signal) return;
            signal.addEventListener('abort', abort, { once: true });
        });
    }
}

module.exports = JobRunner;
