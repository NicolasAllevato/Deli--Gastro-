import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { startVisiblePoll } from "../src/lib/visible-poll.ts";

function fakeDoc() {
  const target = new EventTarget();
  return {
    hidden: false,
    addEventListener: (type: string, fn: () => void) => target.addEventListener(type, fn),
    removeEventListener: (type: string, fn: () => void) => target.removeEventListener(type, fn),
    show() { this.hidden = false; target.dispatchEvent(new Event("visibilitychange")); },
    hide() { this.hidden = true; target.dispatchEvent(new Event("visibilitychange")); },
  };
}

describe("startVisiblePoll", () => {
  it("consulta en cada ciclo con la pestaña visible, no con la oculta, y una vez al volver", () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const doc = fakeDoc();
      let calls = 0;
      const stop = startVisiblePoll(() => calls++, 1000, doc as never);
      mock.timers.tick(2000);
      assert.equal(calls, 2);
      doc.hide();
      mock.timers.tick(5000);
      assert.equal(calls, 2, "oculta: no consulta");
      doc.show();
      assert.equal(calls, 3, "al volver consulta una vez");
      stop();
      mock.timers.tick(5000);
      doc.show();
      assert.equal(calls, 3, "apagado: no consulta más");
    } finally {
      mock.timers.reset();
    }
  });
});
