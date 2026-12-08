import {readFileSync} from 'node:fs';
const version=JSON.parse(readFileSync('package.json')).version;
if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))throw Error('Stable version required');
if(process.env.GITHUB_REF!=='refs/heads/main')throw Error('Releases only from main');
const sha=process.env.GITHUB_SHA, token=process.env.GITHUB_TOKEN;
if(!/^[a-f0-9]{40}$/.test(sha) || !token)throw Error('Release environment missing');
const base='https://api.github.com/repos/lensws/opendoist',tag=`v${version}`;
const headers={Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','Content-Type':'application/json'};
const existing=await fetch(`${base}/releases/tags/${tag}`,{headers});
if(existing.ok){console.log(`${tag} already published; bump package.json for the next release.`);}
else {
 if(existing.status!==404)throw Error(`Release lookup failed (${existing.status})`);
 const ref=await fetch(`${base}/commits/${tag}`,{headers});
 if(ref.ok){if((await ref.json()).sha!==sha)throw Error('Existing tag points to another commit');}
 else if(ref.status!==404 && ref.status!==422)throw Error('Cannot verify release tag');
 const response=await fetch(`${base}/releases`,{method:'POST',headers,body:JSON.stringify({tag_name:tag,target_commitish:sha,name:`OpenDoist ${version}`,generate_release_notes:true,make_latest:'true',body:'Установка и обновление: https://github.com/lensws/opendoist/wiki/Updating'})});
 if(!response.ok)throw Error(`Release publication failed (${response.status})`);
 console.log(`Published ${tag} from ${sha}`);
}
