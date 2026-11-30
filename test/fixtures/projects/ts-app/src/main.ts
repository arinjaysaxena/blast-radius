import { Store, fetchUser, fine, gone, narrowed, nowRequired, soonDeprecated, widened } from 'kit';
import type { Id, Options } from 'kit';

const store = new Store();
store.clear();
const label: string = store.label;
const user = fetchUser('7');
const id: Id = 5;
const opts: Options = { color: 'red' };
gone();
nowRequired();
narrowed(3);
const w: string = widened();
soonDeprecated();
console.log(fine('x'), label, user, id, opts, w);
