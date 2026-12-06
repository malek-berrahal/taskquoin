# language: fr
Fonctionnalité: Fin de run — le commit reste sur la branche du run, la fusion locale est proposée, jamais poussée
  Après l'approbation du commit, Taskquoin donne les deux commandes git exactes qui ramènent le commit dans la
  branche de départ. Dans un terminal, il propose de les lancer (un choix dont l'option par défaut ne fait rien) ;
  dans un script ou un tube, il ne demande rien et ne fusionne rien. Il ne pousse jamais.

  Contexte:
    Soit un dépôt git "calc" dont le test "sum" échoue tant que sum.js n'existe pas
    Et Taskquoin initialisé dans ce dépôt, mémoire désactivée
    Et le propriétaire de test a accepté le risque "connector.write" pour l'agent "challenger"

  @sandbox
  Scénario: Dans un script, le commit approuvé reste sur la branche du run et les deux commandes sont données
    Quand le propriétaire lance la demande "Ajouter une fonction sum"
    Et le propriétaire approuve en tant que "alice"
    Et le propriétaire approuve en tant que "alice"
    Alors la sortie donne les deux commandes git qui ramènent le commit dans la branche de départ
    Et le run est "completed"
    Et la branche de départ n'a pas bougé
