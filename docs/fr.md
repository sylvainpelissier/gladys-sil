# SiL Lausanne

Suivez votre **compteur intelligent des Services Industriels de Lausanne
(SiL)** dans Gladys : consommation réseau par demi-heure, valorisée par Gladys
avec votre contrat d'énergie, et injection solaire (refoulement).

> Les données viennent du portail SiL « Ma consommation », qui publie les
> relevés du compteur avec un décalage d'**un jour ou plus** (parfois
> plusieurs semaines) : ce n'est pas de la mesure temps réel.
> L'autoconsommation solaire n'est **pas** relevée par le compteur, donc seules
> l'énergie soutirée et l'énergie injectée sont connues.

## Prérequis

- Un compte SiL Lausanne avec un compteur intelligent (section « Ma
  consommation »).
- Gladys ≥ 5.3.0 (contrats d'énergie, pays du catalogue).

## Configuration

1. **Compte.** Renseignez l'**email** et le **mot de passe** de votre compte
   lausanne.ch. L'intégration se connecte seule, et se reconnecte quand la
   session du portail expire. Le mot de passe n'est envoyé qu'à
   `www.lausanne.ch`, n'est jamais journalisé, et reste uniquement dans la
   configuration Gladys.
2. **Contrat.** Si votre compte regroupe plusieurs contrats SiL (par exemple
   après un déménagement), renseignez la **référence du contrat** actuel
   (visible dans le sélecteur de contrat en haut du portail) : le portail ne
   renvoie que les relevés du contrat activé. Sinon, laissez-la vide.
3. Laissez `Identifiant du compteur` et `Numéros de registres logiques`
   **vides** : ils sont lus sur le portail après la connexion (ne les
   remplissez que pour les remplacer). Une fois l'appareil créé, ne changez
   plus l'identifiant du compteur : il identifie l'appareil.
4. Cliquez sur **Tester la connexion SiL** : le dernier jour disponible
   s'affiche.
5. Dans **Découverte**, ajoutez l'appareil **Compteur SiL Lausanne**.
6. Cliquez sur **Importer tout l'historique** pour charger le passé
   disponible. Un long historique se poursuit en arrière-plan après la
   réponse du bouton.

## Coût : votre contrat d'énergie

L'intégration ne calcule **aucun coût**. Créez votre contrat dans Gladys et
rattachez-le à ce compteur :

1. Ouvrez **Suivi de l'énergie → Contrats → Créer**.
2. **Compteur :** sélectionnez l'appareil **Compteur SiL Lausanne**.
3. **Modèle / paramètres :** choisissez ou décrivez votre tarif SiL, avec ses
   heures pleines (HP) et creuses (HC) et leurs prix.

Gladys valorise alors chaque demi-heure de **Consommation réseau (30 min)**
avec le contrat, heures pleines et creuses comprises, et l'affiche dans les
widgets d'énergie. Un relevé publié en retard par les SiL est valorisé à son
arrivée.

## Appareil et features

Un appareil **Compteur SiL Lausanne** avec :

| Feature                      | Catégorie / type                           | Rôle                            |
| ---------------------------- | ------------------------------------------ | ------------------------------- |
| Consommation réseau (30 min) | energy-sensor / thirty-minutes-consumption | soutirage HP + HC, valorisé     |
| Injection réseau (index)     | grid-sensor / output-index                 | refoulement cumulé (journalier) |

Le jour le plus récent publié par les SiL est souvent incomplet :
l'intégration le republie à la synchronisation suivante jusqu'à ce qu'il soit
complet.

### Mise à jour depuis une version précédente

Les versions précédentes publiaient des index cumulés et leur propre coût. Ces
features ne sont plus alimentées : dans **Découverte**, mettez à jour
l'appareil pour obtenir la nouvelle feature **Consommation réseau (30 min)**
(et supprimez les anciennes si vous le souhaitez), puis relancez **Importer
tout l'historique**.

## Problèmes de connexion

- **« Connexion refusée, vérifiez l'email et le mot de passe » :** le portail
  a refusé les identifiants. L'intégration arrête d'essayer jusqu'à ce que
  vous les modifiiez (la synchronisation horaire ne peut donc pas bloquer
  votre compte) ; **Tester la connexion SiL** réessaie à la demande.
- **« Unexpected login step » :** le portail vous demande sans doute
  d'accepter de nouvelles conditions d'utilisation. Connectez-vous une fois
  dans un navigateur, acceptez-les, puis testez à nouveau.

L'historique déjà importé est conservé ; la synchronisation reprend où elle
s'était arrêtée.

### Sans enregistrer votre mot de passe

Vous pouvez laisser l'email et le mot de passe vides et coller un **cookie de
session** à la place : connectez-vous au portail, ouvrez une période dans
« Ma consommation », ouvrez les outils de développement (F12) → **Réseau** →
une requête `diamond-smart-data` → clic droit → **Copier** → l'en-tête
`Cookie:` de la requête. Ce cookie expire après quelques jours et doit alors
être recollé. Il est ignoré si un email et un mot de passe sont renseignés.
