/** Generic positional binding only. Repositories own all dialect-specific SQL.
 * Quoted values/identifiers, comments and exact PostgreSQL dollar strings are opaque.
 */
export function bindPostgresParameters(source:string):string {
 let result='',parameter=0,index=0;
 while(index<source.length){
  const start=index,char=source[index];
  if(source.startsWith('--',index)){
   const end=source.indexOf('\n',index+2);index=end<0?source.length:end;
  }else if(source.startsWith('/*',index)){
   let depth=1;index+=2;
   while(index<source.length&&depth){
    if(source.startsWith('/*',index)){depth++;index+=2;}
    else if(source.startsWith('*/',index)){depth--;index+=2;}
    else index++;
   }
  }else if(char==='\''||char==='"'){
   const escaped=char==='\''&&/[eE]/.test(source[index-1]??'')&&!/[A-Za-z_0-9]/.test(source[index-2]??'');
   index++;
   while(index<source.length){
    if(escaped&&source[index]==='\\'){index+=2;continue;}
    if(source[index++]===char){if(source[index]===char){index++;continue;}break;}
   }
  }else if(char==='$'){
   const delimiter=/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(source.slice(index))?.[0];
   if(delimiter){const end=source.indexOf(delimiter,index+delimiter.length);index=end<0?source.length:end+delimiter.length;}
   else index++;
  }else if(char==='?'){result+='$'+ ++parameter;index++;continue;}
  else index++;
  result+=source.slice(start,index);
 }
 return result;
}
