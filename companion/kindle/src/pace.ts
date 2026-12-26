// Call immediately before each request in a serial reader. Count the time
// spent fetching and parsing the previous response toward the interval.
export function requestPacer() {
  let last: number | undefined;
  return async () => {
    if (last !== undefined) {
      const remaining = 400 - Math.max(0, Date.now() - last);
      if (remaining > 0)
        await new Promise((resolve) => setTimeout(resolve, remaining));
    }
    last = Date.now();
  };
}
