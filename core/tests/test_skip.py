"""
Пропуск опенинга по звуку (core/functions/skip) без сети и базы: края зрителю на искусственных отпечатках, куски HLS
и диапазоны байтов MP4 на искусственных списке и таблицах.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import random
import struct
import unittest
from array import array

from core.functions.skip import edges, hls, match, mp4
from core.functions.skip.neighbours import END_PAD, Episode

HEAD_PTS, TAIL_PTS = 2000, 1500  # окна ≈ 248 и 186 с
OP_PTS, ED_PTS = 727, 646  # песни ≈ 90 и 80 с
TAIL_AT = 1200.0


def _episode(rnd: random.Random, op: list[int], op_at: int, ed: list[int], ed_at: int) -> Episode:
    """Серия из шума с песнями: опенинг с точки op_at окна начала, эндинг с точки ed_at окна конца."""
    head = [rnd.getrandbits(32) for _ in range(HEAD_PTS)]
    tail = [rnd.getrandbits(32) for _ in range(TAIL_PTS)]
    head[op_at:op_at + len(op)], tail[ed_at:ed_at + len(ed)] = op, ed
    return Episode(array("I", head), array("I", tail), HEAD_PTS * match.STEP, TAIL_AT, TAIL_AT + TAIL_PTS * match.STEP)


def _box(kind: bytes, *parts: bytes) -> bytes:
    """Бокс MP4: размер, тип, содержимое."""
    body = b"".join(parts)
    return struct.pack(">I4s", 8 + len(body), kind) + body


class Skip(unittest.TestCase):
    """Края зрителю и байты окон."""

    def test_title_edges(self):
        """Две озвучки тайтла: у «a» опенинг посреди файла (+5 с), у «b» — с начала файла (+1 с); эндинг — +5 с,
        конец опенинга — −1 с."""
        rnd = random.Random(25)
        op = [rnd.getrandbits(32) for _ in range(OP_PTS)]
        ed = [rnd.getrandbits(32) for _ in range(ED_PTS)]
        at = {"a": (240, 320, 400, 480), "b": (0, 0, 0, 0)}
        ed_at = (300, 350, 400, 450)
        dubs = {dub: ({n + 1: _episode(rnd, op, p, ed, ed_at[n]) for n, p in enumerate(points)}, 1)
                for dub, points in at.items()}
        found = edges.title_found(dubs)
        for dub, points in at.items():
            for n, p in enumerate(points):
                got = edges.viewer(found[(dub, n + 1)], dubs[dub][0][n + 1].duration)
                start = p * match.STEP + (edges.PAD_BIG if dub == "a" else edges.PAD)
                self.assertAlmostEqual(got.op_start / 10, start, delta=0.3, msg=(dub, n + 1))
                end = (p + OP_PTS - 1) * match.STEP + END_PAD - edges.PAD
                self.assertAlmostEqual(got.op_end / 10, end, delta=0.3)
                ed_start = TAIL_AT + ed_at[n] * match.STEP + edges.PAD_BIG
                self.assertAlmostEqual(got.ed_start / 10, ed_start, delta=0.3)
        self.assertEqual(edges.viewer(found[("b", 1)], 1e4).op_start, 10)

    def test_byte_ranges(self):
        """Куски HLS окон, шифрованный список и кусок нулевой длины — отказ; заголовки боксов и диапазоны байтов MP4."""
        url = "https://example.test/a/index.m3u8"
        text = "#EXTM3U\n" + "".join(f"#EXTINF:6.000,\nseg{i}.ts\n" for i in range(10)) + "#EXT-X-ENDLIST\n"
        w = hls.windows(hls.segments(text, url), head=12.0, tail=12.0)
        self.assertEqual([s.url for s in w.head], ["https://example.test/a/seg0.ts", "https://example.test/a/seg1.ts"])
        self.assertEqual(([s.start for s in w.tail], w.duration, w.head_s, w.tail_start),
                         ([48.0, 54.0], 60.0, 12.0, 48.0))
        with self.assertRaises(ValueError):
            hls.segments('#EXT-X-KEY:METHOD=AES-128,URI="k"\n' + text, url)
        with self.assertRaises(ValueError):
            hls.segments(text.replace("#EXTINF:6.000,", "#EXTINF:0,", 1), url)

        self.assertEqual(mp4.box_header(struct.pack(">I4s", 16, b"ftyp"), 0, 10 ** 6), (b"ftyp", 16, 8))
        large = struct.pack(">I4sQ", 1, b"mdat", 2 ** 33)
        self.assertEqual(mp4.box_header(large, 64, 2 ** 34), (b"mdat", 2 ** 33, 16))
        data_at, n, per = 4096, 1000, 10  # 1000 сэмплов по 1024 при 48 кГц (21,333 с), по 100 байт, по 10 в куске
        chunks = [data_at + i * per * 100 for i in range(n // per)]
        stbl = _box(b"stbl", _box(b"stts", struct.pack(">IIII", 0, 1, n, 1024)),
                    _box(b"stsz", struct.pack(">III", 0, 100, n)),
                    _box(b"stsc", struct.pack(">IIIII", 0, 1, 1, per, 1)),
                    _box(b"stco", struct.pack(f">II{len(chunks)}I", 0, len(chunks), *chunks)))
        mdia = _box(b"mdia", _box(b"mdhd", struct.pack(">IIIIIHH", 0, 0, 0, 48000, n * 1024, 0, 0)),
                    _box(b"hdlr", struct.pack(">II4s", 0, 0, b"soun"), bytes(13)), _box(b"minf", stbl))
        plan = mp4.windows(_box(b"trak", mdia), data_at, head=5.0, tail=5.0)
        self.assertEqual((plan.duration, plan.head_s, plan.tail_start), (21.333, 5.0, 16.333))
        self.assertEqual(plan.ranges, [(data_at, data_at + 46900), (data_at + 53200, data_at + 100000)])


if __name__ == "__main__":
    unittest.main()
