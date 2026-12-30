// UTF-8 replacement decoding without a DOM dependency; no persistent mutable state.
export class Utf8Decoder {
 decode(bytes, length = bytes?.length, keepInitialMark = false) {
  if (typeof keepInitialMark !== 'boolean') return -22;
  if(!(bytes instanceof Uint8Array)||!Number.isInteger(length)||length<0||length>bytes.length)return -22;
  let at=0,result='',first=true;
  while(at<length){
   const lead=bytes[at++];let code=lead,need=0,low=128,high=191;
   if(lead>=194&&lead<=223){code=lead&31;need=1;}
   else if(lead>=224&&lead<=239){code=lead&15;need=2;if(lead===224)low=160;if(lead===237)high=159;}
   else if(lead>=240&&lead<=244){code=lead&7;need=3;if(lead===240)low=144;if(lead===244)high=143;}
   else if(lead>=128)code=65533;
   let consumed=0;
   while(consumed<need&&at<length){const next=bytes[at];if(next<low||next>high)break;
    code=code*64+(next&63);at++;consumed++;low=128;high=191;}
   if(consumed!==need)code=65533;
   // Text may consume an encoding mark; Linux C-string callers explicitly retain that scalar.
   if (keepInitialMark || !first || code !== 65279) result += String.fromCodePoint(code);
   first = false;
  }
  return result;
 }
}
export class Utf8Encoder {
 size(text){let count=0;for(let at=0;at<text.length;at++){let cp=text.codePointAt(at);if(cp>65535)at++;if(cp>=55296&&cp<=57343)cp=65533;count+=cp<128?1:cp<2048?2:cp<65536?3:4;}return count;}
 encode(text){
  if(typeof text!=='string')return -22;let bytes;try{bytes=new Uint8Array(this.size(text));}catch{return -12;}let out=0;
  for(let at=0;at<text.length;at++){let cp=text.codePointAt(at);if(cp>65535)at++;if(cp>=55296&&cp<=57343)cp=65533;
   if(cp<128)bytes[out++]=cp;else if(cp<2048){bytes[out++]=192|(cp>>>6);bytes[out++]=128|(cp&63);}
   else if(cp<65536){bytes[out++]=224|(cp>>>12);bytes[out++]=128|((cp>>>6)&63);bytes[out++]=128|(cp&63);}
   else{bytes[out++]=240|(cp>>>18);bytes[out++]=128|((cp>>>12)&63);bytes[out++]=128|((cp>>>6)&63);bytes[out++]=128|(cp&63);}}
  return bytes;
 }
}
