[MK8_P1_AI_Hook]
moduleMatches = rpx

; Set 0x66(r30) = 1 (REAL isCPU) at KartInfo init — do NOT touch 0x67(r30) (Bullet Bill/Killer)!
0x021bc3d4 = li r7, 1
0x02191420 = nop
