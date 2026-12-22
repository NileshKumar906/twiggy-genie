// Database and SDK messages can contain SQL, parameters or input. Only trusted call sites, known classes and selected operational codes.
export function logFailure(where: string, error: unknown) {
  let code: string | undefined;
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if ('code' in e && typeof e.code === 'string'
      && /^(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|22P02|22003|2350[235]|23514|40001|40P01|42P01|42501|53300|57014|57P01|28P01)$/.test(e.code)) {
      code = e.code;
      break;
    }
  }
  const name = error instanceof Error ? error.constructor.name : '';
  const type = ['Error', 'TypeError', 'DrizzleQueryError', 'DatabaseError', 'ProtocolError'].includes(name) ? name : 'Other';
  console.error(JSON.stringify({ event: 'failure', where, type, code }));
}
