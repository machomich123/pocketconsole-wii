[MK8_P1_AI_Hook]
moduleMatches = rpx

; Set 0x67(r30) = 1 (isAIControlled) at KartInfo init while keeping 0x66(r30) = 0 (Human camera/HUD/GP)
; and let KartDirector::CalcAI (0x02191420) run normal CPU kart AI on Player 1 (no Bullet Bill!).
0x021bc3e8 = li r10, 1
0x02191420 = nop
