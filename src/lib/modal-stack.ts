/** Pila global de modales abiertos: solo el de arriba responde a Escape y el body se bloquea mientras haya alguno. */
export interface ModalStack {
  push: (id: string) => void;
  remove: (id: string) => void;
  isTop: (id: string) => boolean;
  size: () => number;
}

export function createModalStack(): ModalStack {
  let ids: readonly string[] = [];
  return {
    push: (id) => {
      ids = [...ids.filter((x) => x !== id), id];
    },
    remove: (id) => {
      ids = ids.filter((x) => x !== id);
    },
    isTop: (id) => ids.length > 0 && ids[ids.length - 1] === id,
    size: () => ids.length,
  };
}

export const modalStack: ModalStack = createModalStack();
