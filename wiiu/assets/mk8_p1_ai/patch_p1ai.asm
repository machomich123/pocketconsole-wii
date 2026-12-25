[MK8_P1_AI_V81]
moduleMatches = rpx

; Set driverType = 1 (CPU/AI) in KartInfo init (0x021bc3dc: lwz r4, 0x14(r28))
0x021bc3dc = li r4, 1
