on run argv
    set endereco to item 1 of argv
    set separador to item 2 of argv
    set marcador to "[CDM-METRICAS]"
    set limiteData to (current date) - (120 * days)
    set resultado to ""
    tell application "Mail"
        if (count of accounts) is 0 then error "Configure uma conta de e-mail no Mail do Mac."
        set correspondencias to every message of inbox whose sender contains endereco and subject contains marcador and date received is greater than limiteData
        set quantidade to count of correspondencias
        if quantidade > 100 then set quantidade to 100
        repeat with indice from 1 to quantidade
            set mensagem to item indice of correspondencias
            if (extract address from (sender of mensagem)) is endereco then
                set corpo to content of mensagem as text
                if corpo contains "CDM_METRICAS_BEGIN" and corpo contains "CDM_METRICAS_END" then
                    set resultado to resultado & corpo & separador
                end if
            end if
        end repeat
    end tell
    return resultado
end run
