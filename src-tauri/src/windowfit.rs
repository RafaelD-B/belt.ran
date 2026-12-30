//! Janela que cabe no monitor. O plugin `window-state` restaura posição e
//! tamanho da última sessão (e só restaura a posição se ela estiver num monitor
//! que existe), mas não ENCOLHE uma janela salva num monitor grande quando o app
//! abre num menor — nem a reajusta ao arrastá-la para um monitor de outra
//! escala. Aqui: ao abrir e a cada troca de escala (monitor), a janela é
//! limitada à área útil do monitor atual (sem barra de tarefas/Dock) e trazida
//! para dentro dela.

use tauri::{PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

/// Retângulo em px físicos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// Onde a janela deve ficar para caber em `area`; `None` se já cabe.
/// Encolhe o que passar da área (respeitando `min`, que vence se a área for
/// menor) e desloca para dentro o que sobrar para fora.
pub fn fit(win: Rect, area: Rect, min: (u32, u32)) -> Option<Rect> {
    let w = win.w.min(area.w).max(min.0);
    let h = win.h.min(area.h).max(min.1);
    let max_x = area.x + area.w as i32 - w as i32;
    let max_y = area.y + area.h as i32 - h as i32;
    let x = win.x.min(max_x).max(area.x);
    let y = win.y.min(max_y).max(area.y);
    let out = Rect { x, y, w, h };
    (out != win).then_some(out)
}

/// Aplica `fit` à janela no monitor em que ela está. Maximizada/tela cheia: o
/// sistema já cuida. Erros só vão para o stderr (nunca derrubam o app).
pub fn fit_to_monitor<R: Runtime>(window: &WebviewWindow<R>, min_logical: (f64, f64)) {
    let run = || -> tauri::Result<()> {
        if window.is_maximized()? || window.is_fullscreen()? {
            return Ok(());
        }
        let Some(monitor) = window.current_monitor()? else { return Ok(()) };
        let scale = monitor.scale_factor();
        let wa = monitor.work_area();
        let pos = window.outer_position()?;
        let size = window.outer_size()?;
        let min = ((min_logical.0 * scale) as u32, (min_logical.1 * scale) as u32);
        let win = Rect { x: pos.x, y: pos.y, w: size.width, h: size.height };
        let area = Rect { x: wa.position.x, y: wa.position.y, w: wa.size.width, h: wa.size.height };
        if let Some(r) = fit(win, area, min) {
            if (r.w, r.h) != (win.w, win.h) {
                window.set_size(PhysicalSize::new(r.w, r.h))?;
            }
            window.set_position(PhysicalPosition::new(r.x, r.y))?;
        }
        Ok(())
    };
    if let Err(e) = run() {
        eprintln!("belt.ran: couldn't fit the window to the monitor: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { x: 0, y: 25, w: 1440, h: 875 };
    const MIN: (u32, u32) = (1000, 640);

    #[test]
    fn ja_cabe_nao_mexe() {
        assert_eq!(fit(Rect { x: 100, y: 100, w: 1200, h: 700 }, AREA, MIN), None);
    }

    #[test]
    fn maior_que_o_monitor_encolhe_e_entra() {
        // salva num monitor 2560×1440, aberta num notebook 1440×900
        let r = fit(Rect { x: 300, y: 200, w: 2400, h: 1300 }, AREA, MIN).unwrap();
        assert_eq!(r, AREA);
    }

    #[test]
    fn metade_fora_volta_para_dentro_sem_mudar_tamanho() {
        let r = fit(Rect { x: 1000, y: 600, w: 1200, h: 700 }, AREA, MIN).unwrap();
        assert_eq!((r.w, r.h), (1200, 700));
        assert_eq!((r.x, r.y), (240, 200));
    }

    #[test]
    fn monitor_a_esquerda_coordenadas_negativas() {
        let area = Rect { x: -1920, y: 0, w: 1920, h: 1040 };
        let r = fit(Rect { x: -2100, y: -50, w: 1400, h: 900 }, area, MIN).unwrap();
        assert_eq!((r.x, r.y, r.w, r.h), (-1920, 0, 1400, 900));
    }

    #[test]
    fn area_menor_que_o_minimo_respeita_o_minimo() {
        let area = Rect { x: 0, y: 0, w: 900, h: 600 };
        let r = fit(Rect { x: 50, y: 50, w: 1200, h: 800 }, area, MIN).unwrap();
        assert_eq!((r.w, r.h), MIN);
        assert_eq!((r.x, r.y), (0, 0));
    }
}
