// The Shop view (server). Stock is re-read every few seconds (AutoRefresh) so "left" and "Sold out" stay live.
import { Badge, PeanutAmount } from '../../design-system/components.jsx';
import { formatDateTime } from '../../lib/event.js';
import { AutoRefresh } from './bits.jsx';
import ShopBuy from './ShopBuy.jsx';

function when(item) {
  const f = (d) => formatDateTime(d);
  if (item.opensOnPayout && !item.opensAt) return item.closesAt ? `After the Day 2 payout, until ${f(item.closesAt)}` : 'After the Day 2 payout';
  if (item.opensAt && item.closesAt) return `${f(item.opensAt)} – ${f(item.closesAt).replace(/^\d+ \w+,? /, '')}`;
  if (item.opensAt) return `From ${f(item.opensAt)}`;
  if (item.closesAt) return `Until ${f(item.closesAt)}`;
  return 'Any time';
}

function stockText(item) {
  if (item.left == null) return null;
  return `${item.left} of ${item.stock} left${item.stockScope === 'per_room' ? ' in your room' : ''}`;
}

const STATUS = {
  bought: { tone: 'gain', label: 'Bought' },
  sold_out: { tone: 'cloud', label: 'Sold out' },
  open: { tone: 'jelly', label: 'On sale' },
  upcoming: { tone: 'cloud', label: 'Opens later' },
  waiting_payout: { tone: 'cloud', label: 'After the payout' },
  closed: { tone: 'cloud', label: 'Not on sale' },
};

export default function ShopView({ items, available, playing }) {
  return (
    <>
      <AutoRefresh ms={5000} />
      <p className="ex-note">You have <PeanutAmount value={available} size="sm" /> to spend. One of each item per team. Jellos you spend are gone.</p>
      {!playing ? <p className="dash-alert">The shop is for teams that have paid the entry fee.</p> : null}
      <ul className="shop-list">
        {items.map((item) => {
          const s = STATUS[item.status];
          const stock = stockText(item);
          return (
            <li key={item.id} className={`shop-item is-${item.status}`}>
              <div className="shop-top">
                <h2 className="shop-name">{item.name}</h2>
                <PeanutAmount value={item.price} size="md" />
              </div>
              {item.description ? <p className="shop-desc">{item.description}</p> : null}
              <div className="shop-meta">
                <Badge tone={s.tone}>{s.label}</Badge>
                <span>{when(item)}</span>
                {stock && item.status !== 'sold_out' ? <span>{stock}</span> : null}
              </div>
              {item.status === 'open' && playing ? <ShopBuy item={{ id: item.id, name: item.name, price: item.price, kind: item.kind }} available={available} /> : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
