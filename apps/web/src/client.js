// Worker와의 RPC. 문서 하나에 Worker 하나를 쓴다:
//  - 열기를 취소하거나 엔진이 죽어도(WASM trap) 이미 열린 문서의 Worker는 영향을 받지 않는다.
//  - 문서를 닫으면 Worker를 종료해 WASM 메모리를 통째로 돌려준다.
export class DocWorker {
  constructor({ workerUrl, wasmUrl, hangMs = 0 }) {
    this.nextId = 1;
    // hangMs: 요청이 남아 있는데 Worker가 이만큼 아무 말도 없으면 멈춘 것으로 보고 끝낸다.
    // PDF 엔진(pdf.js)은 일부 깨진 글꼴에서 동기 무한 반복에 빠져 Worker 안의 시간 제한이 돌지 못한다(docs/phase4/report-pdf.md 4절).
    this.hangMs = hangMs;
    this.hangTimer = 0;
    this.pending = new Map();
    this.dead = false;
    this.listeners = new Map();
    this.worker = new Worker(workerUrl, { type: 'module' });
    this.worker.onmessage = (e) => this.#onMessage(e.data);
    this.worker.onerror = (e) => {
      e.preventDefault?.();
      this.#fail({ code: 'worker_failed', message: e.message || 'worker error' });
    };
    this.worker.onmessageerror = () => this.#fail({ code: 'worker_crashed', message: 'messageerror' });
    this.ready = this.request('init', { wasmUrl });
    this.ready.catch(() => {});
  }

  #arm() {
    if (!this.hangMs) return;
    clearTimeout(this.hangTimer);
    if (this.pending.size && !this.dead) {
      this.hangTimer = setTimeout(() => {
        this.worker.terminate();
        this.#fail({ code: 'worker_hung', message: 'worker did not answer' });
      }, this.hangMs);
    }
  }

  #onMessage(m) {
    this.#arm();
    if (m.type === 'progress') {
      this.pending.get(m.id)?.onProgress?.(m);
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    this.#arm();
    if (m.ok) p.resolve(m);
    else {
      const err = Object.assign(new Error(m.error.message), m.error);
      if (m.error.fatal) this.dead = true; // WASM trap 뒤의 인스턴스는 믿을 수 없다
      p.reject(err);
    }
  }

  #fail(err) {
    this.dead = true;
    clearTimeout(this.hangTimer);
    for (const p of this.pending.values()) p.reject(Object.assign(new Error(err.message), err));
    this.pending.clear();
  }

  request(type, payload = {}, transfer = [], onProgress) {
    if (this.dead) return Promise.reject(Object.assign(new Error('worker dead'), { code: 'worker_crashed' }));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const idle = !this.pending.size;
      this.pending.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ type, id, ...payload }, transfer);
      if (idle) this.#arm();
    });
  }

  /** 진행 중인 요청을 취소한다 (검색 등 협조적 취소가 가능한 것). */
  post(type, payload = {}) {
    if (!this.dead) this.worker.postMessage({ type, ...payload });
  }

  terminate() {
    this.dead = true;
    clearTimeout(this.hangTimer);
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(Object.assign(new Error('terminated'), { code: 'cancelled' }));
    this.pending.clear();
  }
}
