/**
 * dsh-kgv — thumbnail end-to-end integration test.
 *
 * Exercises the exact agent-tool code path (`kgvSetNodeThumbnail`) against the
 * real default dataset (timbl-card.n3) and a real, CORS-enabled image from
 * Wikimedia. Skips cleanly when the network is unavailable.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { kgvSetNodeThumbnail } from '../src/thumbnail-helpers.js'

const TIM_BERNERS_LEE_IMG = 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4e/Sir_Tim_Berners-Lee_(cropped).jpg/330px-Sir_Tim_Berners-Lee_(cropped).jpg'
const TIMBL_CARD_URL = 'https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3'

test('agent tool pipeline: timbl-card node + real image (skips offline)', async (t) => {
  let online = true
  try {
    await fetch(TIM_BERNERS_LEE_IMG)
  } catch {
    online = false
  }
  if (!online) { t.skip('network unavailable'); return }

  const dir = await mkdtemp(join(tmpdir(), 'kgv-e2e-'))
  try {
    let record = { url: TIMBL_CARD_URL, nodeThumbnails: {} }
    const ctx = {
      plaza: {
        getState: async () => ({ tabs: [{ id: 'kgv', providerId: 'kgv' }] }),
        getTabRecord: async () => record,
        putTabRecord: async (_id, next) => { record = next },
      },
    }

    const result = await kgvSetNodeThumbnail(
      ctx,
      { nodeId: 'https://www.w3.org/People/Berners-Lee/card#i', imageUrl: TIM_BERNERS_LEE_IMG, offsetY: -4, thumbnailDir: dir },
      {},
    )

    assert.equal(result.ok, true)
    assert.ok(result.src.startsWith('/api/kgv-thumbnails/file?'), 'src should point at the cached file URL')
    assert.ok(result.cachedPath.endsWith('.jpeg'), 'image file should be cached to the directory')
    assert.equal(result.dir, dir, 'tool should report the directory it used')
    assert.equal(record.thumbnailDir, dir, 'directory should be persisted back to the record')
    assert.equal(record.nodeThumbnails['https://www.w3.org/People/Berners-Lee/card#i'].src, result.src)
    assert.equal(record.nodeThumbnails['https://www.w3.org/People/Berners-Lee/card#i'].offsetY, -4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
