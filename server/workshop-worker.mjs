import { executeFixture } from './workshop-fixtures.mjs';
process.once('message',async(payload)=>{
  try { process.send({result:await executeFixture(payload)}); }
  catch(error){process.send({error:error.message});}
});
