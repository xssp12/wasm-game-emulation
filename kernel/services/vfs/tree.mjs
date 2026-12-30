// Namespace, links and mutation journal. Declared sibling interfaces: content strategies.
import {MemoryContent,RemoteContent} from './content.mjs';
import {Utf8Encoder} from '../../abi/utf8.mjs';
const TYPES={file:32768,dir:16384,symlink:40960,socket:49152,char:8192,fifo:4096};
export class Tree {
 constructor({now=()=>[0,0],port=null,uid=1000,gid=1000}={}){
  this.now=now;this.port=port;this.gid=gid;this.uid=uid;this.nextInode=1;this.nodes=0;this.encoder=new Utf8Encoder();
  this.mutationSeq=0;this.changed=new Set();this.removed=new Set();this.root=this.node('dir',493);this.root.parent=this.root;
 }
 node(kind,mode,data=null){
  const n={kind,mode:mode&4095,ino:this.nextInode++,nlink:kind==='dir'?2:1,mtime:this.now(),size:0,parent:null,name:'',children:kind==='dir'?new Map():null,
   target:kind==='symlink'?data:null,content:kind==='file'?new MemoryContent(data):null,aliases:new Set(),base:false,dirty:false,writeSeq:0,openCount:0};this.nodes++;return n;
 }
 path(node){if(node===this.root)return '/';const parts=[];while(node!==this.root){parts.push(node.name);node=node.parent;}return '/'+parts.reverse().join('/');}
 resolve(path, cwd = this.root, follow = true, missing = false, search = null) {
  if (typeof path !== 'string' || !path) return -2;
  if (this.encoder.size(path) > 4096) return -36;
  let node = path.startsWith('/') ? this.root : cwd;
  let parts = path.split('/'), at = 0, hops = 0;
  const trailing = path.endsWith('/');
  while (at < parts.length) {
   const name = parts[at++];
   if (!name) continue;
   if (search) {
    // Search is checked before consuming '.', '..' or an ordinary child.
    if (node.kind !== 'dir') return -20;
    const status = search(node);
    if (status < 0) return status;
   }
   if (name === '.') continue;
   if (name === '..') { node = node.parent ?? this.root; continue; }
   if (node.kind !== 'dir') return -20;
   // NAME_MAX is bytes. At most85 UTF16 units always encode into at most255 bytes.
   if (name.length > 255 || name.length > 85 && this.encoder.size(name) > 255) return -36;
   const child = node.children.get(name);
   if (typeof child === 'number') return child;   // a /proc directory of a process that is gone: ESRCH
   if (!child) {
    const rest = parts.slice(at).some(part => part && part !== '.');
    if (missing && !rest) {
     return {parent: node, name, abs: (this.path(node) === '/' ? '' : this.path(node)) + '/' + name};
    }
    return -2;
   }
   const last = !parts.slice(at).some(part => part && part !== '.');
   if (child.kind === 'symlink' && (!last || follow || trailing)) {
    if (child.jump) {   // a magic link (/proc/PID/fd/N, cwd, root): it names the object itself, which may have no path
     const reached = child.jump();
     if (typeof reached === 'number') return reached;
     node = reached; continue;
    }
    if (++hops > 40) return -40;
    if (child.target.startsWith('/')) node = this.root;
    parts = child.target.split('/').concat(parts.slice(at)); at = 0; continue;
   }
   node = child;
  }
  return trailing && node.kind !== 'dir' ? -20 : node;
 }
 attach(parent,name,node){parent.children.set(name,node);if(node.kind==='dir'){node.parent=parent;node.name=name;}node.aliases.add((this.path(parent)==='/'?'':this.path(parent))+'/'+name);}
 changedNode(node){if(node.synth)return;node.dirty=true;node.writeSeq++;node.mtime=this.now();this.mutationSeq++;for(const path of node.aliases)this.changed.add(path);}
 create(path,kind,mode,cwd=this.root,target=null,base=false){
  const place=this.resolve(path,cwd,false,true);if(typeof place==='number')return place;if(!Object.hasOwn(place,'abs'))return -17;if(place.parent.synth)return -13;
  const node=this.node(kind,mode,target);node.base=base;this.attach(place.parent,place.name,node);if(!base)this.changedNode(node);return node;
 }
 mkdirp(path,base=false){let at=this.root;for(const name of path.split('/').filter(Boolean)){let next=at.children.get(name);if(next&&next.kind!=='dir')return -20;
   if(!next){next=this.node('dir',493);next.base=base;this.attach(at,name,next);if(!base)this.changedNode(next);}at=next;}return at;}
 seed(entries){
  for(const entry of entries){const split=entry.path.lastIndexOf('/');this.mkdirp(entry.path.slice(0,split),true);
   const kind=entry.type==='dir'?'dir':entry.type==='symlink'?'symlink':'file';let n=this.resolve(entry.path,this.root,false);
   if(typeof n==='number')n=this.create(entry.path,kind,entry.mode??(kind==='dir'?493:420),this.root,kind==='symlink'?entry.target:null,true);
   if(typeof n==='number')return n;if(kind==='file'){const bytes=typeof entry.data==='string'?this.encoder.encode(entry.data):entry.data??new Uint8Array();
    n.content=entry.remote?new RemoteContent(entry.remote,entry.size,this.port):this.port&&!this.port.onlyRemote?new RemoteContent(entry.path,entry.size??bytes.length,this.port):new MemoryContent(bytes);n.size=entry.size??bytes.length;}}
  this.changed.clear();this.removed.clear();this.mutationSeq=0;return 0;
 }
 unlink(path,cwd=this.root,directory=false){
  const n=this.resolve(path,cwd,false);if(typeof n==='number')return n;if(n===this.root)return directory?-16:-21;if(n.synth)return -13;
  if(directory&&n.kind!=='dir')return -20;if(!directory&&n.kind==='dir')return -21;if(directory&&n.children.size)return -39;
  const place=this.parentPlace(path,cwd);if(typeof place==='number')return place;place.parent.children.delete(place.name);n.aliases.delete(place.abs);n.nlink--;
  this.changed.add(place.abs);if(n.base)this.removed.add(place.abs);this.mutationSeq++;return 0;
 }
 parentPlace(path,cwd=this.root){
  const clean=path.replace(/\/+$/,''),slash=clean.lastIndexOf('/'),name=clean.slice(slash+1),parent=this.resolve(slash<0?'.':clean.slice(0,slash)||'/',cwd,true);
  if(typeof parent==='number')return parent;if(parent.kind!=='dir')return -20;if(!name||name==='.'||name==='..')return -22;
  return {parent,name,abs:(this.path(parent)==='/'?'':this.path(parent))+'/'+name};
 }
 link(oldPath,newPath,cwd=this.root){const n=this.resolve(oldPath,cwd,false);if(typeof n==='number')return n;if(n.kind==='dir')return -1;
  const place=this.resolve(newPath,cwd,false,true);if(typeof place==='number')return place;if(!Object.hasOwn(place,'abs'))return -17;if(n.synth||place.parent.synth)return -13;this.attach(place.parent,place.name,n);n.nlink++;this.changedNode(n);return 0;}
 rename(oldPath,newPath,cwd=this.root,noreplace=false){
  const old=this.parentPlace(oldPath,cwd),to=this.parentPlace(newPath,cwd);if(typeof old==='number')return old;if(typeof to==='number')return to;
  const n=old.parent.children.get(old.name);if(!n)return -2;if(n.synth||to.parent.synth)return -13;const target=to.parent.children.get(to.name);if(n===target)return 0;if(target&&noreplace)return -17;
  if(target){if(n.kind==='dir'&&target.kind!=='dir')return -20;if(n.kind!=='dir'&&target.kind==='dir')return -21;if(target.children?.size)return -39;}
  if(n.kind==='dir'){let parent=to.parent;while(parent!==this.root){if(parent===n)return -22;parent=parent.parent;}if(parent===n)return -22;}
  if(target){target.aliases.delete(to.abs);target.nlink--;}
  old.parent.children.delete(old.name);n.aliases.delete(old.abs);this.attach(to.parent,to.name,n);
  this.changed.add(old.abs);if(n.base)this.removed.add(old.abs);this.changedNode(n);return 0;
 }
 stat(node){if(node.statRecord)return node.statRecord();return {kind:node.kind,mode:TYPES[node.kind]|node.mode,size:node.kind==='dir'?4096:node.kind==='symlink'?this.encoder.size(node.target):node.content?.size??0,blocks:node.kind==='dir'?0:node.kind==='symlink'?8*Math.ceil(this.encoder.size(node.target)/4096):node.content?.blocks??0,nlink:node.kind==='dir'?this.directoryLinks(node):node.nlink,ino:node.ino,mtime:node.mtime,uid:this.uid,gid:this.gid,dev:2049,rdev:node.rdev??0};}
 // ext4 and tmpfs count `2 + subdirectories` for a directory (btrfs reports 1). The count is derived, so a mkdir, rmdir or rename can never leave it stale.
 directoryLinks(node){let links=2;for(const child of node.children.values())if(child.kind==='dir')links++;return links;}
 inspectStat(path){const n=this.resolve(path);if(typeof n==='number')return null;const s=this.stat(n);return {kind:s.kind,mode:s.mode,size:s.size,nlink:s.nlink};}
 read(path){const n=this.resolve(path);if(typeof n==='number'||!n.content)return null;let bytes;try{bytes=new Uint8Array(n.content.size);}catch{return null;}
  return n.content.readAt(0,bytes)===bytes.length?bytes:null;}
 list(path){const n=this.resolve(path);return typeof n==='number'||n.kind!=='dir'?null:[...n.children.keys()].sort();}
}
