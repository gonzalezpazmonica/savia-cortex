// Runs `pause` at the end of every restore of this process, with the lock held and the transaction open, until the
// function it returns is called.
import { Store } from '../../src/store.ts';

export function atEndOfRestore(pause: () => void): () => void {
  const own = Store.prototype as unknown as {endRestore: () => void};
  const end = own.endRestore;
  own.endRestore = function (this: Store) {
    end.call(this);
    pause();
  };
  return () => { own.endRestore = end; };
}
