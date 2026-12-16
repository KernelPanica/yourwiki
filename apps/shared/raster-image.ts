/** Inspect inert raster signatures and canvas dimensions without decoding or rewriting frames. */
export const maxRasterPixels=40_000_000;
export type RasterImage={contentType:string;width:number;height:number};
export function rasterImage(bytes:Uint8Array):RasterImage|null{
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),n=bytes.length;
 const ascii=(start:number,length:number)=>String.fromCharCode(...bytes.subarray(start,start+length));
 const result=(contentType:string,width:number,height:number):RasterImage=>({contentType,width,height});
 if(n>=24&&ascii(0,8)==='\x89PNG\r\n\x1a\n'&&ascii(12,4)==='IHDR')return result('image/png',view.getUint32(16),view.getUint32(20));
 if(n>=10&&/^GIF8[79]a$/.test(ascii(0,6)))return result('image/gif',view.getUint16(6,true),view.getUint16(8,true));
 if(n>=12&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP'){
  const end=view.getUint32(4,true)+8;if(end>n)return null;
  for(let offset=12;offset+8<=end;){
   const type=ascii(offset,4),size=view.getUint32(offset+4,true),at=offset+8;if(at+size>end)return null;
   const u24=(p:number)=>bytes[p]!+bytes[p+1]!*256+bytes[p+2]!*65536;
   if(type==='VP8X'&&size>=10)return result('image/webp',1+u24(at+4),1+u24(at+7));
   if(type==='VP8 '&&size>=10&&ascii(at+3,3)==='\x9d\x01\x2a')return result('image/webp',view.getUint16(at+6,true)&0x3fff,view.getUint16(at+8,true)&0x3fff);
   if(type==='VP8L'&&size>=5&&bytes[at]===0x2f){const bits=view.getUint32(at+1,true);return result('image/webp',1+(bits&0x3fff),1+((bits>>>14)&0x3fff));}
   offset=at+size+(size%2);
  }
 }
 if(n>=4&&bytes[0]===0xff&&bytes[1]===0xd8){
  let offset=2;
  while(offset<n){
   if(bytes[offset++]!==0xff)return null;while(offset<n&&bytes[offset]===0xff)offset++;
   const marker=bytes[offset++];if(marker===undefined||marker===0xda||marker===0xd9)return null;
   if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
   if(offset+2>n)return null;const length=view.getUint16(offset);if(length<2||offset+length>n)return null;
   if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&length>=8)return result('image/jpeg',view.getUint16(offset+5),view.getUint16(offset+3));
   offset+=length;
  }
 }
 if(n>=26&&ascii(0,2)==='BM'){
  const size=view.getUint32(14,true);
  if(size===12)return result('image/bmp',view.getUint16(18,true),view.getUint16(20,true));
  if(size>=40&&n>=54)return result('image/bmp',view.getInt32(18,true),Math.abs(view.getInt32(22,true)));
 }
 return null;
}
export function rasterWithinLimit(image:RasterImage){return image.width>0&&image.height>0&&image.width*image.height<=maxRasterPixels;}
