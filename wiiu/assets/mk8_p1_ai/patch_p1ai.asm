[MK8_P1_AI_V81]
moduleMatches = 0x4DD74133, 0xB0B72984, 0xC9DFF862 ; Turbo_0005000e1010ec00_v81.rpx

; In KartInfo init (0x021bc3dc..0x021bc3ec):
;   srwi r10, r7, 5      ; isCPU = (driverType == 1)
;   stb r10, 0x67(r30)   ; kartInfo->isCPU
0x021bc3e8 = li r10, 1
