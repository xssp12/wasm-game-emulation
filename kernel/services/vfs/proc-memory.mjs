// Read-only proc memory snapshot from the same quantities used by sysinfo.
export class ProcMemory {
 constructor({facts,encoder}){this.facts=facts;this.encoder=encoder;}
 // the text of /proc/meminfo, from the quantities sysinfo uses
 text(){
  const report=this.facts,lines=[['MemTotal',Math.floor(report.total/1024)],['MemFree',Math.floor(report.free/1024)],['MemAvailable',Math.floor(report.free/1024)],['Buffers',0],['Cached',0],['SwapTotal',0],['SwapFree',0]];
  return lines.map(([name,value])=>(name+':').padEnd(16,' ')+value+' kB\n').join('');
 }
}
