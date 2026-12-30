// File capability adapter. Declared VFS sibling interface: Tree nodes/content.
import {OPEN} from '../../abi/consts.mjs';
export class NodeFile {
 constructor(tree,node){this.tree=tree;this.node=node;this.kind=node.kind;this.seekable=true;this.statusFlags=32768;this.mmapSource=node.synth?null:node.content??null;this.seekEndInvalid=node.synth===true&&node.kind==='file';   // a /proc file has no end to seek from (EINVAL), as Linux's seq_filenode.openCount++;
  if(node.children)this.directoryEntries=()=>node.gone?.()?-2:[{name:'.',node},{name:'..',node:node.parent??node},...[...node.children].map(([name,entry])=>({name,node:entry}))];}
 get size(){return this.node.synth&&this.node.content?this.node.content.size:this.tree.stat(this.node).size;}   // a /proc file reads as long as its text, though stat says 0
 readAt(offset,into){return this.node.content?this.node.content.readAt(offset,into):-21;}
 writeAt(offset,from){if(!this.node.content)return -21;const result=this.node.content.writeAt(offset,from);if(result>0)this.tree.changedNode(this.node);return result;}
 truncate(size){if(!this.node.content)return -21;const result=this.node.content.truncate(size);if(result===0)this.tree.changedNode(this.node);return result;}
 allocate(mode,offset,length){if(!this.node.content)return -21;const result=this.node.content.allocate(mode,offset,length);if(result===0)this.tree.changedNode(this.node);return result;}
 stat(){return this.tree.stat(this.node);}
 pollMask(){return 5;}
 ioctl(){return -25;}
 release(){this.node.openCount--;}
}
// `resolved`: the caller's own resolution of the same path with the same arguments (the kernel looks at the node before it opens it)
export function openNode(tree,path,flags,mode,cwd,resolved){
 // O_PATH ignores access/create/exclusive/truncate flags before namespace or byte effects.
 if (flags & OPEN.PATH) flags &= OPEN.PATH | OPEN.DIRECTORY | OPEN.NOFOLLOW | OPEN.CLOEXEC;
 let node=resolved!==undefined?resolved:tree.resolve(path,cwd,(flags&OPEN.NOFOLLOW)===0,(flags&OPEN.CREAT)!==0);
 if((flags&(OPEN.CREAT|OPEN.EXCL))===(OPEN.CREAT|OPEN.EXCL)){const existing=tree.resolve(path,cwd,false);if(typeof existing!=='number')return -17;}
 if(typeof node!=='number'&&Object.hasOwn(node,'abs')){if(!(flags&OPEN.CREAT))return -2;if(flags&OPEN.DIRECTORY)return -2;if(node.parent.synth)return -13;const fresh=tree.node('file',mode);tree.attach(node.parent,node.name,fresh);tree.changedNode(fresh);node=fresh;}
 if(typeof node==='number'){
  if(node!==-2||!(flags&OPEN.CREAT))return node;if(flags&OPEN.DIRECTORY)return -2;
  node=tree.create(path,'file',mode,cwd);if(typeof node==='number')return node;
 }
 if(node.kind==='symlink'&&!(flags&OPEN.PATH))return -40;
 if(node.synth&&!node.writable&&!(flags&OPEN.PATH)&&(flags&3))return -13;   // /proc is read-only, but for comm
 if(flags&OPEN.DIRECTORY&&node.kind!=='dir')return -20;
 if(node.kind==='dir'&&(flags&3))return -21;
 const file=new NodeFile(tree,node);
 if((flags&OPEN.TRUNC)&&(flags&3)&&node.content){const result=file.truncate(0);if(result<0){file.release();return result;}}
 return file;
}
