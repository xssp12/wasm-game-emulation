// FS-context mask exchange: the core owns sharing, inheritance and creation policy.
function umask(context, mask) {
  // Linux umask retains only permission bits and returns the old shared FS mask.
  return context.filesystem.exchangeUmask(context.thread, mask & 0o777);
}

export default Object.freeze({
  abi: 1,
  id: 'kernel3-linux-filesystem-context-v1',
  handlers: Object.freeze([
    Object.freeze({number: 95, variant: 'linux', handle: umask}),
  ]),
});
