from bilibili_transcriber.transcript import TimedEntry, merge_chunk_entries


def test_merge_chunk_entries_offsets_segments_and_deduplicates_overlap():
    entries = merge_chunk_entries(
        [
            (0.0, [TimedEntry(0.0, 1.0, " 第一行 ")]),
            (
                5.0,
                [
                    TimedEntry(0.0, 1.0, "第一行"),
                    TimedEntry(1.2, 2.0, "第二行"),
                    TimedEntry(2.0, 2.0, "应忽略"),
                ],
            ),
        ]
    )

    assert entries == [
        TimedEntry(0.0, 1.0, "第一行"),
        TimedEntry(6.2, 7.0, "第二行"),
    ]
