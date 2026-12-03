// SPDX-License-Identifier: GPL-3.0-or-later
//! [`local_ai::shutdown`] frees every loaded model before the process exits. It stops engines
//! for the whole process, so it has a test binary of its own.

#![cfg(feature = "llama")]

use std::path::PathBuf;
use std::time::{Duration, Instant};

use local_ai::{CancellationToken, CommandContext, Engine, EngineOptions, Error, GenerateRequest};

#[test]
fn returns_at_once_with_no_model_loaded() {
    let start = Instant::now();
    assert!(local_ai::shutdown(Duration::from_secs(5)));
    assert!(start.elapsed() < Duration::from_secs(1));
}

/// Run with `LOCAL_AI_TEST_MODEL` (see `inference.rs`).
#[tokio::test]
#[ignore = "needs a real model file (LOCAL_AI_TEST_MODEL)"]
async fn frees_a_loaded_model_while_its_engine_is_still_held() {
    let path = PathBuf::from(
        std::env::var_os("LOCAL_AI_TEST_MODEL")
            .expect("set LOCAL_AI_TEST_MODEL to the 0.5B Q4_K_M GGUF file"),
    );
    let engine = Engine::load(path, EngineOptions::default())
        .await
        .expect("model loads");
    // The engine is still held (as a request in flight would hold it): the model is freed all
    // the same, and the engine refuses work from then on.
    let stopped = tokio::task::spawn_blocking(|| local_ai::shutdown(Duration::from_secs(10)))
        .await
        .expect("shutdown runs");
    assert!(stopped);
    let request = GenerateRequest {
        prompt: "list files".into(),
        context: CommandContext::default(),
    };
    let err = engine
        .generate(&request, &CancellationToken::new())
        .await
        .expect_err("no engine after shutdown");
    assert!(
        matches!(err, Error::Inference(_) | Error::Cancelled),
        "{err:?}"
    );
}
