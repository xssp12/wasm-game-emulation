import {findLow} from './memory-group.mjs';
// Read/validate before publication; sibling interfaces ELF planner, stack and space.
import {parseElf,placeElf,applyElf} from './elf.mjs';
import {stackImage} from './stack.mjs';
import {Utf8Decoder} from '../../abi/utf8.mjs';
import {MAP} from '../../abi/consts.mjs';
export class ImageLoader {
 #validateWriter = null;
 bindWriter(validate) {
  if (typeof validate !== 'function' || this.#validateWriter && this.#validateWriter !== validate) {
   throw new TypeError('original image writer already bound');
  }
  this.#validateWriter = validate;
 }
 #check() {this.#validateWriter?.();}
 constructor(kernel){this.k=kernel;this.decoder=new Utf8Decoder();}
 executable(path,argv,depth=0){
  if(depth>4)return -40;const node=this.k.tree.resolve(path);if(typeof node==='number')return node;if(node.kind!=='file')return -13;
  const bytes=this.k.tree.read(path);if(!bytes)return -5;
  if(bytes[0]===35&&bytes[1]===33){const newline=bytes.indexOf(10),line=this.decoder.decode(bytes,newline<0?bytes.length:newline).slice(2).trim(),split=line.search(/\s/),interpreter=split<0?line:line.slice(0,split),argument=split<0?'':line.slice(split).trim();
   return this.executable(interpreter,[interpreter,...(argument?[argument]:[]),path,...argv.slice(1)],depth+1);}
  const elf=parseElf(bytes);return typeof elf==='number'?elf:{path,bytes,elf,argv};
 }
 prepare(spec){
  this.#check();
  this.staging=null;const result=this.prepareImage(spec);
  const discarded=typeof result==='number'&&this.staging?this.k.releaseSpace(this.staging.space,this.staging.image):0;
  this.staging=null;return discarded<0?discarded:result;
 }
 prepareImage(spec) {
  this.#check();
  const k = this.k, argv = spec.argv ?? [spec.exec];
  const loaded = this.executable(spec.exec, argv.length ? argv : ['']);
  if (typeof loaded === 'number') return loaded;this.#check();
  let interpreter = null;
  if (loaded.elf.interpreter !== null) {
   if (loaded.elf.interpreter === '') return -13;
   interpreter = this.executable(loaded.elf.interpreter, [loaded.elf.interpreter]);
   if (typeof interpreter === 'number') return interpreter;
   if (interpreter.elf.type !== 3 || (interpreter.elf.bits ?? 64) !== (loaded.elf.bits ?? 64)) return -8;   // the image's own class
  }
  this.#check();
  const image = k.nextImage++, space = k.imageSpace(spec, loaded.elf);
  if (typeof space === 'number') return space;
  // an image above 4 GiB runs only in a translated space; a direct space refuses it as before (ENOEXEC)
  if (!space.va && [loaded, interpreter].some(x => x && (x.elf.loads.some(s => s.address + s.memsz > 4294967296) || x.elf.metadata.some(m => m.address + m.bytes.length > 4294967296)))) return -8;
  space.mode32 = loaded.elf.bits === 32;                                   // the space's mode (the facade compiles and stores by it)
  this.staging = {space, image};const main = placeElf(loaded.elf, space);
  if (typeof main === 'number') return main;
  const check = () => this.#check();
  let status = applyElf(main, space, image, loaded.bytes, loaded.path, check);
  if (status < 0) return status;
  let interp = null;
  if (interpreter) {
   interp = placeElf(interpreter.elf, space, 268435456);if (typeof interp === 'number') return interp;
   status = applyElf(interp, space, image, interpreter.bytes, interpreter.path, check);
   if (status < 0) return status;
  }
  const stackBase = findLow(space, 8388608 + 4096, 65536);
  if (stackBase < 0) return stackBase;
  const guard = (space.va ?? space).map(image, stackBase, 4096, 0, MAP.FIXED | MAP.ANONYMOUS, '[stack guard]');
  if (guard < 0) return guard;
  const stack = (space.va ?? space).map(image, stackBase + 4096, 8388608, 3, MAP.FIXED | MAP.ANONYMOUS, '[stack]');
  if (stack < 0) return stack;
  const random = new Uint8Array(16);k.ports.entropy.fill(random);this.#check();
  // The registered auxiliary vector in Linux's order (set 152: AT_MINSIGSTKSZ first, AT_SECURE last); the stack image appends AT_RANDOM, AT_EXECFN, AT_PLATFORM and AT_NULL.
  const aux = [[51,4096],[16,0x178bfbff],[6,4096],[17,100],[3,main.phdr],[4,main.elf.phent],[5,main.elf.phnum],[7,interp?.base ?? 0],
   [8,0],[9,main.entry],[11,k.uid],[12,k.uid],[13,k.gid],[14,k.gid],[23,0]];
  const env = Object.entries(spec.env ?? {}).map(([key,value]) => key + '=' + value);
  const initial = stackImage({top:stackBase + 4096 + 8388608, argv:loaded.argv, env,
   execfn:spec.exec, aux, random, bits:loaded.elf.bits ?? 64});
  if (typeof initial === 'number') return initial;
  if (space.va) {
   let done = 0;
   for (const [at, n] of space.va.boxRanges(initial.sp, initial.top - initial.sp)) {
    const marked = space.zero.mark(at, at + n);this.#check();if (marked < 0) return marked;
    new Uint8Array(space.memory.buffer).set(initial.bytes.subarray(done, done + n), at); done += n;
   }
  } else if (this.#validateWriter) {
   // Preparation may catch a nested uncertain failure: check again before the raw stack copy.
   const marked = space.zero.mark(initial.sp, initial.top);this.#check();
   if (marked < 0) return marked;
   new Uint8Array(space.memory.buffer).set(initial.bytes, initial.sp);
  } else {
   new Uint8Array(space.memory.buffer).set(initial.bytes, initial.sp);space.zero.mark(initial.sp, initial.top);
  }
  return {space, image, entry:interp?.entry ?? main.entry, stack:initial.sp, brk:main.brk,
   argv:loaded.argv, env, execPath:spec.exec,
   auxv:aux.concat([[25,initial.random],[31,initial.exec],[15,initial.platform],[0,0]])};   // /proc/PID/auxv and /proc/PID/environ read these
 }
}
