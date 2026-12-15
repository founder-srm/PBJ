// Open/high/low/close candles for one team's price during a pitch interval. Pure (no DB), shared by the board API.
//   trades: [{ price: number, at: Date }] sorted by time, all inside [from, to]
//   startPrice: the price when the interval began (last trade before it, or the base price)
// Empty buckets are flat candles at the last close, so the chart reads as continuous time.
export function buildCandles({ trades, startPrice, from, to, bucketSeconds = 30, maxCandles = 60 }) {
  const start = from.getTime();
  const end = Math.max(to.getTime(), start + 1000);
  // Long intervals use wider buckets so the projector never shows more than maxCandles.
  let size = bucketSeconds * 1000;
  while ((end - start) / size > maxCandles) size *= 2;
  const count = Math.max(1, Math.ceil((end - start) / size));

  const candles = [];
  let last = startPrice, i = 0;
  for (let k = 0; k < count; k++) {
    const t0 = start + k * size, t1 = t0 + size;
    const c = { t: new Date(t0).toISOString(), o: last, h: last, l: last, c: last, n: 0 };
    while (i < trades.length && trades[i].at.getTime() < t1) {
      const p = trades[i].price;
      c.h = Math.max(c.h, p);
      c.l = Math.min(c.l, p);
      c.c = p;
      c.n++;
      i++;
    }
    last = c.c;
    candles.push(c);
  }
  const all = [startPrice, ...trades.map((t) => t.price)];
  return {
    bucketSeconds: size / 1000,
    candles,
    ohlc: { o: startPrice, h: Math.max(...all), l: Math.min(...all), c: last },
  };
}
