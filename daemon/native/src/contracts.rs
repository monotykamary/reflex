//! Same declarations generate serde types and the two UI bindings.
#![allow(non_snake_case, dead_code)]
macro_rules! wire {
    ($($name:ident { $($field:ident : $ty:ty $(=> $key:literal)?,)* })*) => {$(
        #[derive(Debug,serde::Deserialize,serde::Serialize)]
        pub struct $name {
            $($(#[serde(rename=$key)])? pub $field: $ty,)*
        }
    )*}
}
include!("wire.rs");
