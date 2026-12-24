import QuantumCircuit from "quantum-circuit";

type Options = { condition?: { creg?: unknown } };
type Placement = {
  numQubits: number;
  numCols(): number;
  addGate(name: string, column: number, wires: number | number[], options?: Options): unknown;
  lastNonEmptyPlace(wires: number[], usingCregs?: boolean): number;
};

/**
 * A quantum-circuit instance whose column placement is tracked per wire. The
 * library's own search rescans the grid for every appended gate, which grows
 * quadratically with circuit length; the resulting layout is the same.
 */
export function createCircuit() {
  const circuit = new QuantumCircuit();
  const placement = circuit as unknown as Placement;
  const occupied: number[] = [];
  /** Last column holding a measurement or conditional gate, which blocks every wire. */
  let barrier = -1;
  const addGate = placement.addGate;

  placement.lastNonEmptyPlace = function (wires, usingCregs) {
    const low = Math.min(...wires);
    let high = Math.max(...wires);
    if (usingCregs) high = Math.max(high, this.numQubits - 1);
    let last = barrier;
    for (let wire = low; wire <= high; wire += 1) last = Math.max(last, occupied[wire] ?? -1);
    return Math.min(last, this.numCols() - 1);
  };

  placement.addGate = function (name, column, wires, options) {
    const list = Array.isArray(wires) ? wires : [wires];
    const global = name === "measure" || Boolean(options?.condition?.creg);
    const target = column < 0 ? this.lastNonEmptyPlace(list, global) + 1 : column;
    const added = addGate.call(this, name, target, wires, options);
    if (global) barrier = Math.max(barrier, target);
    else {
      const high = Math.max(...list);
      for (let wire = Math.min(...list); wire <= high; wire += 1) occupied[wire] = Math.max(occupied[wire] ?? -1, target);
    }
    return added;
  };

  return circuit;
}

/** The parser reports `{ line, col, msg }` objects; this keeps the sentence. */
export function parserMessages(errors: unknown[]): string[] {
  return errors.map((error) => {
    const { msg, message } = (error ?? {}) as { msg?: string; message?: string };
    return msg ?? message ?? String(error);
  });
}
