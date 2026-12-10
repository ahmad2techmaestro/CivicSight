// Tiny pub/sub so pages that hold map or scene state outside React Query can refresh when the server pushes a change.
type Fn = () => void;
const subs = new Set<Fn>();
export const onLiveChange = (fn: Fn) => { subs.add(fn); return () => { subs.delete(fn); }; };
export const emitLiveChange = () => subs.forEach((f) => f());
