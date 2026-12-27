export function configure(): void {
  // violation: bare `delay` hides its unit
  const delay = 200;

  // violation: bare `interval` hides its unit
  const interval = 5000;

  // compliant: unit suffix makes the value unambiguous
  const connectionTimeoutMS = 5000;
  const retryDelayS = 2;

  // compliant: `timeout` and `ttl` are settled as seconds
  const timeout = 5;
  const ttl = 3600;

  void delay;
  void interval;
  void connectionTimeoutMS;
  void retryDelayS;
  void timeout;
  void ttl;
}
