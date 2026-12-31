// The paired page refuses loopback and takes only a private address that the named interface has (SC-012), with no
// option to say otherwise. To serve on this computer alone, the process of the test reads 127.0.0.0/8 as a private
// block and says that the loopback interface has those of its addresses that a test listens on. Nothing here is in the
// product.
import { syncBuiltinESMExports } from 'node:module';
import { BlockList } from 'node:net';
import os from 'node:os';

// A private block that holds no address of any test.
const asPrivate = (address: string) => address.replace(/^127\.0\./, '10.127.');

// Returns what undoes it.
export function loopbackAsPrivate(): () => void {
  const {addAddress, addSubnet, check} = BlockList.prototype as unknown as Record<string, (...args: any[]) => any>;
  Object.assign(BlockList.prototype, {
    addAddress(this: BlockList, address: string, family?: string) { return addAddress.call(this, asPrivate(address), family); },
    // The block of loopback stays itself, so that nothing that is asked about it is inside.
    addSubnet(this: BlockList, address: string, prefix: number, family?: string) {
      return addSubnet.call(this, address === '127.0.0.0' && prefix === 8 ? address : asPrivate(address), prefix, family);
    },
    check(this: BlockList, address: string, family?: string) { return check.call(this, asPrivate(address), family); },
  });
  const interfaces = os.networkInterfaces;
  os.networkInterfaces = () => {
    const found = interfaces();
    const lo = found.lo ?? [];
    return {...found, lo: [...lo, ...lo.filter(entry => entry.address === '127.0.0.1').map(entry => ({...entry, address: '127.0.0.2'}))]};
  };
  syncBuiltinESMExports();
  return () => {
    Object.assign(BlockList.prototype, {addAddress, addSubnet, check});
    os.networkInterfaces = interfaces;
    syncBuiltinESMExports();
  };
}
