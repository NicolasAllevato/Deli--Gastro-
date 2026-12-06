@AGENTS.md

## Comentarios en el código

### Al escribir
- No escribas comentarios que repitan lo que el código ya dice. Si un bloque necesita que le expliquen qué hace, primero busca un nombre más claro para la función o la variable, o sácalo a una función con nombre propio.
- Comenta solo el porqué que el código no puede decir solo: un parche para un error de una librería o de un proveedor, una regla del negocio que no es obvia, un número o un orden que parece un error y no lo es, o una advertencia de algo que se rompe si lo cambias.
- Un comentario del porqué cabe en una o dos líneas y da la razón, no la historia. No narres el cambio ("agregué esto", "antes era así", "arreglo del bug"): eso va en el mensaje del commit.
- No dejes código comentado. Si sobra, se borra; git lo guarda.
- Si el proyecto ya documenta su API pública con docstrings o JSDoc, respeta ese formato solo en lo público, y que diga qué recibe, qué devuelve y cuándo falla.

### Al leer
- El código manda, el comentario no. Antes de cambiar o explicar una función, léela completa, y lo que llama si hace falta. No te quedes con su comentario ni con su nombre.
- Si un comentario no coincide con lo que hace el código, no decidas tú cuál está bien. Avísame con el archivo y la línea, qué dice el comentario y qué hace el código, y pregúntame antes de seguir.
- No tomes un comentario como prueba de que algo funciona o de que un caso está cubierto. Compruébalo en el código o en las pruebas.

### Al cambiar
- Si tu cambio vuelve falso un comentario, actualízalo o bórralo en ese mismo cambio.
- No borres comentarios del porqué que ya existían solo por limpiar. Si crees que uno ya no aplica, pregúntame.
- Estas reglas mandan sobre el estilo del código de alrededor: aunque el archivo esté lleno de comentarios, no agregues más de los que solo repiten el código.
