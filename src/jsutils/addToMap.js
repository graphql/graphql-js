/** @internal */
export default function addToMap<K, T>(
  map: Map<K, Array<T>>,
  key: K,
  item: T,
): void {
  const group = map.get(key);
  if (group === undefined) {
    map.set(key, [item]);
  } else {
    group.push(item);
  }
}
