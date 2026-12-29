/** Remembers the last answer, for as long as the question stays the same. For what is asked on every frame. */
export function memoizeLast<Args extends readonly unknown[], Result>(
  work: (...args: Args) => Result,
): (...args: Args) => Result {
  let last: { args: Args; result: Result } | undefined;
  return (...args) => {
    if (!last || last.args.length !== args.length || !last.args.every((value, i) => Object.is(value, args[i]))) {
      last = { args, result: work(...args) };
    }
    return last.result;
  };
}
