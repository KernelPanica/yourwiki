export function time(value:number) {
  if(!Number.isSafeInteger(value)||value<0)throw Error('Invalid job time');
}

export function leaseExpiresAt(now:number,duration:number) {
  time(now);
  if(!Number.isSafeInteger(duration)||duration<1||duration>3_600_000)throw Error('Invalid job lease');
  const expires=now+duration;
  time(expires);
  return expires;
}

export function retryAvailableAt(now:number,delay:number) {
  time(now);
  if(!Number.isSafeInteger(delay)||delay<0||delay>86_400_000)throw Error('Invalid job failure metadata');
  const available=now+delay;
  time(available);
  return available;
}
