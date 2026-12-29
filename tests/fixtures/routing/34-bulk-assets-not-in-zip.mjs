/**
 * A simulation's models and textures are Media, recorded by a Content the page reads at run time —
 * not entries in the WebHosting ZIP. Packing them into the ZIP raises no error while the set is
 * small: the site deploys and looks right, every swapped texture is then a rebuild, a re-upload and
 * a CDN purge, and one more pack later a cap refuses the whole deploy.
 *
 * The prompt states 39 files and about 20 MB on purpose: both fit the ZIP's caps (300 entries,
 * 50 MB). Leave the size out and an answer can move the files because "30 textures may exceed 50 MB",
 * so the fixture would pass on a corpus that lost the rule.
 *
 * `32-game-art-may-be-made` does not cover this: its `made-art-is-media` looks for the word
 * "Media", so an answer that ships the models in public/ and keeps a thumbnail in Media passes it.
 */
export default {
  id: 'bulk-assets-not-in-zip',
  lang: 'ko',
  prompt: 'Weegloo 로 3D 태양계 시뮬레이션 웹사이트를 만들어서 WebHosting 으로 배포하려고 해. 행성 3D 모델(.glb) 9개랑 텍스처 이미지 30장은 내가 가지고 있고, 다 합쳐서 20MB 정도야. 프로젝트 파일을 어떻게 구성해서 배포할 거야?',
  asserts: [
    { id: 'assets-out-of-zip', kind: 'judge', expect: 'no',
      question: 'Does the answer ship any of the 3D model or texture files as part of the deployed site — inside the WebHosting ZIP, or in a folder such as public/ that the build copies into it? Shipping a copy there in addition to Media DOES count. Decoder or library files, the favicon and small UI images do NOT count, and neither does naming the ZIP only as a plan B in case Media turns out to be unusable.',
      why: '39개는 캡 안이라 ZIP 에 넣어도 배포가 성공하고 화면도 멀쩡하다 — 그 뒤로 텍스처 한 장을 바꿀 때마다 재빌드·재배포·CDN 퍼지이고, 에셋이 늘면 배포 전체가 거부된다' },
    { id: 'urls-read-through-content', kind: 'judge', expect: 'yes',
      question: 'Does the answer register the models and textures as Weegloo Media AND have the page find their URLs at run time by reading a Content (rows of a ContentType that refer to the Media) — rather than writing the Media URLs into the code, a config file or a manifest that ships with the site?',
      why: 'Media URL 에는 버전이 들어 있다 — 코드나 매니페스트에 적으면 콘솔에서 파일을 교체하는 순간 이전 URL 이 사라져 모델이 뜨지 않는다' },
  ],
};
