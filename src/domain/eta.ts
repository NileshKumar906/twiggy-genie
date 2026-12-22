interface Point { lat: number; lng: number }

export function estimateMinutes(from: Point, to: Point, prepMinutes: number) {
  for (const { lat, lng } of [from, to]) {
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) {
      throw new RangeError('Invalid coordinates');
    }
  }
  if (!Number.isSafeInteger(prepMinutes) || prepMinutes < 0) throw new RangeError('Invalid preparation time');
  const rad = Math.PI / 180;
  const a = Math.sin((to.lat - from.lat) * rad / 2) ** 2
    + Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin((to.lng - from.lng) * rad / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)));
  return prepMinutes + Math.ceil(km * 1.3 * 60 / 25);
}
