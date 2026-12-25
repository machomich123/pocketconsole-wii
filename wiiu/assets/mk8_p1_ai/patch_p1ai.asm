[MK8_P1_AI_V81]
moduleMatches = rpx

; Set kartInfo->isCPU = 1 (0x021bc3e8) while preserving isHuman (0x66)
; for camera, HUD, and lap/finish tracking!
0x021bc3e8 = li r10, 1
